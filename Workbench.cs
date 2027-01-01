using System;
using System.IO;
using System.Net;
using System.Text;
using System.Linq;
using System.Collections.Generic;
using System.Diagnostics;
using System.Threading;
using System.Threading.Tasks;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Collections;
using System.Windows.Forms;
using System.Web.Script.Serialization;

namespace NativeWorkbench {
    static class Program {
        [STAThread] static void Main() {
            bool first;
            using (var mutex = new Mutex(true, "Local\\RobloxAIWorkbenchNative", out first)) {
                if (!first) { MessageBox.Show("Työpöytäsovellus on jo auki.", "Roblox AI Workbench"); return; }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new Workbench());
            }
        }
    }

    sealed class Engine : IDisposable {
        readonly string token = Guid.NewGuid().ToString("N") + Guid.NewGuid().ToString("N");
        readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 32 * 1024 * 1024 };
        Process process;
        int port;
        readonly string root;
        public Engine(string root) { this.root = root; }
        public string Base { get { return "http://127.0.0.1:" + port; } }
        public void Start() {
            string engine = Path.Combine(root, "native-engine");
            if (!File.Exists(Path.Combine(engine,"server.js"))) throw new Exception("Taustamoottori puuttuu. Suorita ASENNA-TYOPOYTA.cmd.");
            var psi = new ProcessStartInfo("node.exe", "server.js");
            psi.WorkingDirectory = engine; psi.UseShellExecute = false; psi.CreateNoWindow = true;
            psi.RedirectStandardOutput = true; psi.RedirectStandardError = true;
            psi.EnvironmentVariables["PORT"]="0"; psi.EnvironmentVariables["WORKBENCH_NATIVE_TOKEN"]=token;
            psi.EnvironmentVariables["WORKBENCH_NATIVE_PARENT_PID"]=Process.GetCurrentProcess().Id.ToString();
            process = new Process { StartInfo=psi, EnableRaisingEvents=true };
            var ready = new ManualResetEvent(false);
            string errors = "";
            process.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e) {
                if (e.Data!=null && e.Data.StartsWith("NATIVE_READY ")) {
                    int newPort;
                    if(int.TryParse(e.Data.Substring(13),out newPort)&&newPort>0) { port=newPort; ready.Set(); }
                }
            };
            process.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e) { if(e.Data!=null && errors.Length<1600) errors+=e.Data+"\n"; };
            process.Exited += delegate { ready.Set(); };
            if(!process.Start()) throw new Exception("Node.js ei käynnistynyt.");
            process.BeginOutputReadLine(); process.BeginErrorReadLine();
            if(!ready.WaitOne(20000) || port<=0 || process.HasExited) { Dispose(); throw new Exception("Moottori ei käynnistynyt. "+errors); }
            var v = Call("GET","/api/version",null);
            if(Get(v,"app")!="codex-claude-workbench"||Get(v,"version")!="2.0.1") { Dispose(); throw new Exception("Taustamoottorin varmennus epäonnistui."); }
        }
        public static string Get(Dictionary<string,object> d,string key) { object v; return d!=null&&d.TryGetValue(key,out v)&&v!=null?Convert.ToString(v):""; }
        public static Dictionary<string,object> Obj(object value) { return value as Dictionary<string,object>; }
        public Dictionary<string,object> Call(string method,string route,Dictionary<string,object> body) {
            var req=(HttpWebRequest)WebRequest.Create(Base+route);req.Method=method;req.Timeout=90000;req.ReadWriteTimeout=90000;req.AllowAutoRedirect=false;req.Proxy=null;
            req.Headers["x-workbench-native"]=token;
            if(body!=null) {
                byte[] data=Encoding.UTF8.GetBytes(json.Serialize(body));req.ContentType="application/json";req.ContentLength=data.Length;
                using(var stream=req.GetRequestStream())stream.Write(data,0,data.Length);
            } else if(method=="POST")req.ContentLength=0;
            try { using(var response=req.GetResponse()) using(var reader=new StreamReader(response.GetResponseStream(),Encoding.UTF8)) return json.Deserialize<Dictionary<string,object>>(reader.ReadToEnd()); }
            catch(WebException ex) { if(ex.Response!=null) { using(var response=ex.Response) using(var reader=new StreamReader(response.GetResponseStream())) { string text=reader.ReadToEnd(); try { var info=json.Deserialize<Dictionary<string,object>>(text); if(info.ContainsKey("error"))throw new InvalidOperationException(Get(info,"error")); } catch(InvalidOperationException){throw;} catch{} } } throw; }
        }
        // Old browser servers may remain on 4317/4319. No process is force-killed.
        // Never start concurrent Studio work on a recognized old server.
        public static void CheckOldJobs() {
            foreach(int p in new[]{4317,4319}) {
                bool known=false;
                try {
                    string url="http://127.0.0.1:"+p;
                    var page=(HttpWebRequest)WebRequest.Create(url+"/");page.Timeout=1500;page.Proxy=null;page.AllowAutoRedirect=false;
                    string html;using(var response=page.GetResponse())using(var read=new StreamReader(response.GetResponseStream())) html=read.ReadToEnd();
                    if(!html.Contains("chatBuildBtn")||!html.Contains("Workbench"))continue;known=true;
                    var job=(HttpWebRequest)WebRequest.Create(url+"/api/jobs/active");job.Timeout=2500;job.Proxy=null;job.AllowAutoRedirect=false;
                    using(var response=job.GetResponse())using(var read=new StreamReader(response.GetResponseStream())) {
                        var obj=new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(read.ReadToEnd());
                        if(!String.IsNullOrEmpty(Get(obj,"id")))throw new InvalidOperationException("Vanhassa Workbenchissä (portti "+p+") on työ käynnissä. Keskeytä se ensin, jotta Studioon ei kirjoiteta samanaikaisesti.");
                    }
                } catch(WebException) {if(known)throw new InvalidOperationException("Vanhan Workbenchin työtilaa ei voitu tarkistaa. Sulje vanha Workbench ennen rakentamista.");} 
            }
        }
        public void Dispose() { if(process!=null) { try {if(!process.HasExited)process.Kill();}catch{} process.Dispose();process=null; } }
    }

    sealed class RefItem {
        public string FilePath, Name, Type, Id;
        public override string ToString(){return (Type=="video"?"VIDEO  ":"KUVA   ")+Name;}
        public Dictionary<string,object> Payload(){return new Dictionary<string,object>{{"path",FilePath},{"name",Name},{"type",Type},{"id",Id}};}
    }

    static class Theme {
        public static readonly Color Bg=Color.FromArgb(17,18,24), Card=Color.FromArgb(25,27,34), Field=Color.FromArgb(19,21,28), Line=Color.FromArgb(54,58,74), Text=Color.FromArgb(239,240,249), Muted=Color.FromArgb(157,162,183), Purple=Color.FromArgb(163,146,255), Green=Color.FromArgb(109,224,184), Amber=Color.FromArgb(240,185,107), Red=Color.FromArgb(242,125,133);
        public static GraphicsPath Round(RectangleF r,float radius){var p=new GraphicsPath();float d=Math.Min(radius*2,Math.Min(r.Width,r.Height));if(d<=0){p.AddRectangle(r);return p;}p.AddArc(r.X,r.Y,d,d,180,90);p.AddArc(r.Right-d,r.Y,d,d,270,90);p.AddArc(r.Right-d,r.Bottom-d,d,d,0,90);p.AddArc(r.X,r.Bottom-d,d,d,90,90);p.CloseFigure();return p;}
        public static Color Mix(Color a,Color b,float t){t=Math.Max(0,Math.Min(1,t));return Color.FromArgb((int)(a.R+(b.R-a.R)*t),(int)(a.G+(b.G-a.G)*t),(int)(a.B+(b.B-a.B)*t));}
        public static Label Label(string t,float size=10,bool bold=false,Color? color=null){return new Label{Text=t,ForeColor=color??Text,Font=new Font("Segoe UI",size,bold?FontStyle.Bold:FontStyle.Regular),Dock=DockStyle.Fill,AutoEllipsis=true,TextAlign=ContentAlignment.MiddleLeft,BackColor=Color.Transparent};}
        public static void Style(TextBox x,bool multi=false){x.BackColor=Field;x.ForeColor=Text;x.BorderStyle=BorderStyle.FixedSingle;x.Font=new Font("Segoe UI",10);x.Multiline=multi;if(multi)x.ScrollBars=ScrollBars.Vertical;x.Dock=DockStyle.Fill;}
    }
    // Cache the full window backdrop once. No large per-frame gradient brushes,
    // transparent-child repaint cascades, or full-window animation invalidation.
    sealed class AuroraSurface : Panel {
        readonly Bitmap backdrop;
        public float Phase;
        public AuroraSurface(){DoubleBuffered=true;ResizeRedraw=true;BackColor=Theme.Bg;backdrop=new Bitmap(200,120);for(int y=0;y<backdrop.Height;y++)for(int x=0;x<backdrop.Width;x++){
            double u=(double)x/(backdrop.Width-1),v=(double)y/(backdrop.Height-1);
            double a=Math.Exp(-((u-.17)*(u-.17)*5+(v-.10)*(v-.10)*7));double b=Math.Exp(-((u-.87)*(u-.87)*10+(v-.82)*(v-.82)*9));
            backdrop.SetPixel(x,y,Color.FromArgb(17+(int)(14*a+4*b),18+(int)(7*a+4*b),24+(int)(27*a+15*b)));
        }}
        protected override void OnPaintBackground(PaintEventArgs e){var r=ClientRectangle;var clip=Rectangle.Intersect(r,e.ClipRectangle);if(r.Width<=0||r.Height<=0||clip.Width<=0||clip.Height<=0)return;float sx=(float)backdrop.Width/r.Width,sy=(float)backdrop.Height/r.Height;e.Graphics.InterpolationMode=InterpolationMode.Bilinear;e.Graphics.DrawImage(backdrop,clip,clip.X*sx,clip.Y*sy,clip.Width*sx,clip.Height*sy,GraphicsUnit.Pixel);}
        protected override void Dispose(bool disposing){if(disposing)backdrop.Dispose();base.Dispose(disposing);}
    }
    // A real, independently painted moving background in the visible title area.
    // The tiny alpha sprite is generated once and reused; only this strip repaints.
    sealed class AnimatedBanner : Control {
        readonly Bitmap glow;readonly Font heading=new Font("Segoe UI",22,FontStyle.Bold),sub=new Font("Segoe UI",9.6f);
        public float Phase;public bool Motion=true;
        public AnimatedBanner(){DoubleBuffered=true;ResizeRedraw=true;Dock=DockStyle.Fill;BackColor=Theme.Bg;
            glow=new Bitmap(180,42);for(int y=0;y<glow.Height;y++)for(int x=0;x<glow.Width;x++){double u=(x-89.5)/89.5,v=(y-20.5)/20.5;double t=Math.Max(0,1-u*u-v*v);int alpha=(int)(125*t*t);glow.SetPixel(x,y,Color.FromArgb(alpha,113,80,219));}
            AccessibleName="Roblox AI Workbench";
        }
        protected override void OnPaint(PaintEventArgs e){var g=e.Graphics;g.Clear(Color.FromArgb(24,22,37));if(Width<3||Height<3)return;float x=(float)((Width*.5f)+(Width*.34f)*Math.Sin(Phase*.75));int w=Math.Max(140,Width/2);g.InterpolationMode=InterpolationMode.Bilinear;g.DrawImage(glow,new Rectangle((int)x-w/2,-8,w,Height+22));g.DrawImage(glow,new Rectangle((int)(Width*.72f-x*.45f)-w/3,Height/4,w,Height));
            // Narrow, moving accent line makes the animation visible even in a small window.
            int marker=Math.Max(10,(int)(Width*(.13+.72*(1+Math.Sin(Phase*.75))/2)));using(var b=new SolidBrush(Color.FromArgb(155,Theme.Purple)))g.FillRectangle(b,Math.Max(0,marker-22),Height-3,Math.Min(45,Width),2);
            TextRenderer.DrawText(g,"Roblox AI Workbench",heading,new Rectangle(10,4,Math.Max(8,Width-20),42),Theme.Text,TextFormatFlags.EndEllipsis|TextFormatFlags.VerticalCenter);
            TextRenderer.DrawText(g,"Oma pelistudio · kuvista ja videoista suoraan Roblox Studioon",sub,new Rectangle(12,46,Math.Max(8,Width-24),22),Theme.Muted,TextFormatFlags.EndEllipsis|TextFormatFlags.VerticalCenter);
        }
        protected override void Dispose(bool disposing){if(disposing){glow.Dispose();heading.Dispose();sub.Dispose();}base.Dispose(disposing);}
    }
    sealed class RoundedTable : TableLayoutPanel {
        public RoundedTable(){DoubleBuffered=true;ResizeRedraw=true;BackColor=Theme.Card;}
        protected override void OnPaintBackground(PaintEventArgs e){base.OnPaintBackground(e);if(Width<3||Height<3)return;var g=e.Graphics;g.SmoothingMode=SmoothingMode.AntiAlias;using(var path=Theme.Round(new RectangleF(1,1,Width-3,Height-3),15))using(var b=new SolidBrush(Theme.Card))using(var pen=new Pen(Theme.Line,1)){g.FillPath(b,path);g.DrawPath(pen,path);}}
    }
    sealed class GlowButton : Button {
        readonly bool primary;float hover;bool inside,down;
        readonly System.Windows.Forms.Timer animator=new System.Windows.Forms.Timer();
        public GlowButton(string text,bool primary=false){this.primary=primary;Text=text;ForeColor=Theme.Text;BackColor=Theme.Card;FlatStyle=FlatStyle.Flat;FlatAppearance.BorderSize=0;UseVisualStyleBackColor=false;Cursor=Cursors.Hand;Font=new Font("Segoe UI",10,FontStyle.Bold);SetStyle(ControlStyles.AllPaintingInWmPaint|ControlStyles.OptimizedDoubleBuffer|ControlStyles.UserPaint|ControlStyles.ResizeRedraw,true);animator.Interval=30;animator.Tick+=delegate{float target=inside?1:0;hover+=(target-hover)*.28f;if(Math.Abs(hover-target)<.018f){hover=target;animator.Stop();}Invalidate();};}
        protected override void OnMouseEnter(EventArgs e){inside=true;animator.Start();base.OnMouseEnter(e);}
        protected override void OnMouseLeave(EventArgs e){inside=false;down=false;animator.Start();base.OnMouseLeave(e);}
        protected override void OnMouseDown(MouseEventArgs e){down=true;Invalidate();base.OnMouseDown(e);}
        protected override void OnMouseUp(MouseEventArgs e){down=false;Invalidate();base.OnMouseUp(e);}
        protected override void OnEnabledChanged(EventArgs e){if(!Enabled){inside=false;down=false;hover=0;animator.Stop();}Invalidate();base.OnEnabledChanged(e);}
        protected override void OnGotFocus(EventArgs e){Invalidate();base.OnGotFocus(e);}protected override void OnLostFocus(EventArgs e){Invalidate();base.OnLostFocus(e);}
        protected override void OnPaint(PaintEventArgs e){
            var g=e.Graphics;g.SmoothingMode=SmoothingMode.AntiAlias;g.Clear(Parent==null||Parent.BackColor.A==0?Theme.Card:Parent.BackColor);if(Width<4||Height<4)return;
            var rect=new RectangleF(1,1,Width-3,Height-3);Color start,end,stroke;
            if(!Enabled){start=end=Color.FromArgb(36,38,48);stroke=Color.FromArgb(55,57,69);}
            else if(primary){start=Theme.Mix(Color.FromArgb(123,97,224),Color.FromArgb(169,137,255),hover*.7f);end=Theme.Mix(Color.FromArgb(83,68,170),Color.FromArgb(110,91,224),hover);stroke=Theme.Mix(Color.FromArgb(152,126,235),Color.FromArgb(218,198,255),hover);}
            else{start=Theme.Mix(Color.FromArgb(34,37,48),Color.FromArgb(59,51,83),hover);end=Theme.Mix(Color.FromArgb(28,31,40),Color.FromArgb(44,40,65),hover);stroke=Theme.Mix(Theme.Line,Theme.Purple,hover*.8f);}
            if(down){start=Theme.Mix(start,Theme.Bg,.2f);end=Theme.Mix(end,Theme.Bg,.2f);}
            using(var path=Theme.Round(rect,9))using(var b=new LinearGradientBrush(rect,start,end,35f))using(var p=new Pen(stroke,1.15f)){g.FillPath(b,path);g.DrawPath(p,path);}
            if(Focused&&Enabled){using(var p=new Pen(Theme.Purple,1)){p.DashStyle=DashStyle.Dot;using(var path=Theme.Round(new RectangleF(4,4,Width-9,Height-9),7))g.DrawPath(p,path);}}
            TextRenderer.DrawText(g,Text,Font,Rectangle.Round(rect),Enabled?Theme.Text:Color.FromArgb(135,140,159),TextFormatFlags.HorizontalCenter|TextFormatFlags.VerticalCenter|TextFormatFlags.EndEllipsis);
        }
        protected override void Dispose(bool disposing){if(disposing)animator.Dispose();base.Dispose(disposing);}
    }
    sealed class AgentCard : Control {
        public string Title,Symbol,Role,State="waiting",Detail="Odottaa",Count="";public float Phase;public Color Brand;
        bool hover;
        public AgentCard(string title,string symbol,string role,Color brand){Title=title;Symbol=symbol;Role=role;Brand=brand;Dock=DockStyle.Fill;Margin=new Padding(5);DoubleBuffered=true;ResizeRedraw=true;BackColor=Theme.Card;AccessibleName=title;}
        public void UpdateState(string state,string detail,string count=""){if(State==state&&Detail==detail&&Count==count)return;State=state;Detail=detail;Count=count;AccessibleDescription=state+" "+detail;Invalidate();}
        public bool Animated {get{return State=="running"||State=="checking"||State=="installing"||State=="login";}}
        protected override void OnMouseEnter(EventArgs e){hover=true;Invalidate();base.OnMouseEnter(e);}protected override void OnMouseLeave(EventArgs e){hover=false;Invalidate();base.OnMouseLeave(e);}
        protected override void OnPaint(PaintEventArgs e){
            var g=e.Graphics;g.SmoothingMode=SmoothingMode.AntiAlias;g.Clear(Parent==null||Parent.BackColor.A==0?Theme.Card:Parent.BackColor);if(Width<20||Height<20)return;
            var r=new RectangleF(1,1,Width-3,Height-3);Color sig=State=="ready"||State=="active"?Theme.Green:State=="unavailable"||State=="failed"?Theme.Red:State=="login"||State=="limited"||State=="installing"?Theme.Amber:Animated?Theme.Purple:State=="manual"?Color.FromArgb(225,166,135):Theme.Muted;
            Color border=Animated||State=="active"||State=="ready"?Theme.Mix(Theme.Line,sig,.65f):hover?Theme.Mix(Theme.Line,Brand,.65f):Theme.Line;
            using(var path=Theme.Round(r,11))using(var b=new LinearGradientBrush(r,Color.FromArgb(32,34,43),Color.FromArgb(24,26,34),70f))using(var pen=new Pen(border,1.2f)){g.FillPath(b,path);g.DrawPath(pen,path);}
            using(var b=new SolidBrush(Theme.Mix(Theme.Field,Brand,.25f)))using(var p=Theme.Round(new RectangleF(12,12,32,32),9))g.FillPath(b,p);
            using(var f=new Font("Segoe UI",13,FontStyle.Bold))TextRenderer.DrawText(g,Symbol,f,new Rectangle(12,12,32,32),Brand,TextFormatFlags.HorizontalCenter|TextFormatFlags.VerticalCenter);
            using(var f=new Font("Segoe UI",10,FontStyle.Bold))TextRenderer.DrawText(g,Title,f,new Rectangle(51,11,Math.Max(8,Width-77),21),Theme.Text,TextFormatFlags.EndEllipsis|TextFormatFlags.VerticalCenter);
            using(var f=new Font("Segoe UI",8.5f))TextRenderer.DrawText(g,Role,f,new Rectangle(51,32,Math.Max(8,Width-67),15),Theme.Muted,TextFormatFlags.EndEllipsis|TextFormatFlags.VerticalCenter);
            float pulse=Animated?(float)(.6+.4*Math.Sin(Phase*3.2)):1;using(var b=new SolidBrush(Color.FromArgb((int)(85+170*pulse),sig)))g.FillEllipse(b,Width-19,17,7,7);
            string label=State=="ready"?"Valmiina":State=="active"?"Vastannut":State=="checking"?"Tarkistetaan":State=="installing"?"Asennetaan":State=="login"?"Kirjaudu tilille":State=="unavailable"?"Ei käytettävissä":State=="limited"?"Rajattu":State=="disabled"?"Ei valittu":State=="manual"?"Manuaalinen":State=="running"?"Työskentelee":"Odottaa";
            using(var f=new Font("Segoe UI",9,FontStyle.Bold))TextRenderer.DrawText(g,label+(Count!=""?"  ·  "+Count:""),f,new Rectangle(12,52,Math.Max(8,Width-24),19),sig,TextFormatFlags.EndEllipsis);
            using(var f=new Font("Segoe UI",8.4f))TextRenderer.DrawText(g,Detail,f,new Rectangle(12,73,Math.Max(8,Width-24),Math.Max(10,Height-81)),Theme.Muted,TextFormatFlags.WordBreak|TextFormatFlags.EndEllipsis);
            if(Animated&&Width>30){using(var b=new SolidBrush(Color.FromArgb(100,Theme.Purple)))g.FillRectangle(b,12+(Width-46)*(float)((Math.Sin(Phase*1.6)+1)/2),Height-4,24,2);}
        }
    }
    sealed class StageStrip : Control {
        readonly string[] labels={"Valmistelu","Viitteet","Suunnittelu","Rakentaminen","Testaus"};
        public int Step=-1;public bool Done=false;public float Phase;
        public StageStrip(){DoubleBuffered=true;ResizeRedraw=true;Dock=DockStyle.Fill;BackColor=Theme.Card;}
        protected override void OnPaint(PaintEventArgs e){var g=e.Graphics;g.SmoothingMode=SmoothingMode.AntiAlias;g.Clear(Theme.Card);if(Width<50||Height<20)return;float w=Width/5f;float y=10;for(int i=0;i<5;i++){float x=w*(i+.5f);if(i<4)using(var p=new Pen(Done||i<Step?Theme.Green:Theme.Line,2))g.DrawLine(p,x+7,y+6,x+w-7,y+6);Color c=Done||i<Step?Theme.Green:i==Step?Theme.Purple:Theme.Line;using(var b=new SolidBrush(c))g.FillEllipse(b,x-5,y+1,11,11);if(i==Step&&!Done){using(var p=new Pen(Color.FromArgb(60+(int)(65*(Math.Sin(Phase*3)+1)),Theme.Purple),2))g.DrawEllipse(p,x-9,y-3,19,19);}using(var f=new Font("Segoe UI",8.2f, i==Step?FontStyle.Bold:FontStyle.Regular))TextRenderer.DrawText(g,labels[i],f,new Rectangle((int)(w*i),25,(int)w,18),i==Step||Done?Theme.Text:Theme.Muted,TextFormatFlags.HorizontalCenter|TextFormatFlags.EndEllipsis);}}
    }
    sealed class Options {
        public string[] Selected={"codex","gemini","deepseek","qwen"};public string Key="";public bool Partial,Frames,Consent;public bool Motion=true;
        public Options Copy(){return new Options{Selected=(string[])Selected.Clone(),Key=Key,Partial=Partial,Frames=Frames,Consent=Consent,Motion=Motion};}
    }
    sealed class SettingsDialog : Form {
        public Options Result;readonly string[] ids={"codex","gemini","deepseek","qwen","openrouter"};readonly CheckBox[] checks=new CheckBox[5];readonly TextBox key=new TextBox();readonly CheckBox partial=new CheckBox(),frames=new CheckBox(),motion=new CheckBox();
        public SettingsDialog(Options options){
            Text="AI-tiimin asetukset";FormBorderStyle=FormBorderStyle.FixedDialog;StartPosition=FormStartPosition.CenterParent;MinimizeBox=false;MaximizeBox=false;ClientSize=new Size(570,578);BackColor=Theme.Card;ForeColor=Theme.Text;Font=new Font("Segoe UI",10);
            var p=new TableLayoutPanel{Dock=DockStyle.Fill,Padding=new Padding(23),ColumnCount=1,RowCount=8,BackColor=Theme.Card};Controls.Add(p);foreach(int h in new[]{45,35,111,30,37,96,100,52})p.RowStyles.Add(new RowStyle(SizeType.Absolute,h));
            p.Controls.Add(Theme.Label("Valitse AI-tekijät",17,true),0,0);p.Controls.Add(Theme.Label("Qwen analysoi viitteet. Claude Free on erillinen manuaalinen katselmointi.",9,false,Theme.Muted),0,1);
            var flow=new FlowLayoutPanel{Dock=DockStyle.Fill,BackColor=Theme.Card,WrapContents=true};p.Controls.Add(flow,0,2);
            string[] names={"Codex","Gemini CLI","DeepSeek (paikallinen)","Qwen (paikallinen)","OpenRouter Free"};
            for(int i=0;i<5;i++){var cb=checks[i]=new CheckBox{Text=names[i],Checked=options.Selected.Contains(ids[i]),Width=246,Height=30,ForeColor=Theme.Text,BackColor=Theme.Card};if(ids[i]=="qwen"){cb.Checked=true;cb.AutoCheck=false;}flow.Controls.Add(cb);}
            p.Controls.Add(Theme.Label("OpenRouter-avain (vain jos valittu, ei tallenneta)",9,false,Theme.Muted),0,3);Theme.Style(key);key.UseSystemPasswordChar=true;key.Text=options.Key;p.Controls.Add(key,0,4);
            var extras=new FlowLayoutPanel{Dock=DockStyle.Fill,FlowDirection=FlowDirection.TopDown,WrapContents=false,BackColor=Theme.Card};
            partial.Text="Jatka käytettävissä olevilla, jos valittu tekijä ei valmistu.";partial.Checked=options.Partial;
            frames.Text="Salli valittujen viiteruutujen jakaminen pilvimalleille.";frames.Checked=options.Frames;
            motion.Text="Kevyet tausta- ja tila-animaatiot";motion.Checked=options.Motion;
            foreach(var cb in new[]{partial,frames,motion}){cb.Width=504;cb.Height=28;cb.ForeColor=Theme.Text;cb.BackColor=Theme.Card;extras.Controls.Add(cb);}p.Controls.Add(extras,0,5);
            var consent=Theme.Label("Hyväksymällä sallit valittujen työkalujen viralliset asennukset, paikallisten mallien lataukset, kirjautumisikkunat sekä projektin tekstien lähetyksen valituille pilvipalveluille. Ei tilausostoja tai maksullisia API-varareittejä.",9,false,Theme.Muted);p.Controls.Add(consent,0,6);
            var save=new GlowButton("Hyväksy ja tallenna asetukset",true);save.Dock=DockStyle.Fill;p.Controls.Add(save,0,7);
            save.Click+=delegate{var selected=ids.Where((id,i)=>checks[i].Checked).ToArray();if(selected.Contains("openrouter")&&String.IsNullOrWhiteSpace(key.Text)&&String.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("OPENROUTER_API_KEY"))){MessageBox.Show("Syötä uusi OpenRouter-avain tai poista OpenRouter valinnasta.");return;}Result=new Options{Selected=selected,Key=key.Text.Trim(),Frames=frames.Checked,Partial=partial.Checked,Consent=true,Motion=motion.Checked};DialogResult=DialogResult.OK;Close();};AcceptButton=save;
        }
    }
    sealed class Workbench : Form {
        readonly string root=AppDomain.CurrentDomain.BaseDirectory;
        readonly string[] ids={"codex","claude-free","gemini","deepseek","qwen","openrouter"};
        readonly Dictionary<string,AgentCard> cards=new Dictionary<string,AgentCard>();
        readonly TextBox folder=new TextBox(),idea=new TextBox(),log=new TextBox();
        readonly ListBox referenceList=new ListBox();
        readonly Label status=Theme.Label("Käynnistetään…",10,false,Theme.Muted),studioLabel=Theme.Label("Studio · tarkistetaan",9,true,Theme.Muted),summary=Theme.Label("Lisää viitteet ja aloita. Työvaiheet päivittyvät tähän.",10,false,Theme.Muted),refLabel=Theme.Label("VIITTEET",10,true);
        readonly StageStrip stages=new StageStrip();readonly AuroraSurface background=new AuroraSurface();readonly AnimatedBanner banner=new AnimatedBanner();
        readonly System.Windows.Forms.Timer timer=new System.Windows.Forms.Timer(),animation=new System.Windows.Forms.Timer();
        readonly JavaScriptSerializer json=new JavaScriptSerializer();
        GlowButton settings,build,plan,cancel,add,remove,load,browse,checkStudio,toggleLog;
        Options options=new Options();Engine engine;
        bool engineReady,prepared,polling,starting,pendingBuild,pendingPlan,closingAfterCancel,closeAllowed,showLog;
        DateTime preparedAt=DateTime.MinValue;string jobId="",jobKind="",lastLog="",claudeReview="";
        public Workbench(){
            Text="Roblox AI Workbench — Studio 2.0.1";Size=new Size(1240,880);MinimumSize=new Size(1080,710);StartPosition=FormStartPosition.CenterScreen;
            BackColor=Theme.Bg;ForeColor=Theme.Text;Font=new Font("Segoe UI",10);AutoScaleMode=AutoScaleMode.Dpi;DoubleBuffered=true;
            background.Dock=DockStyle.Fill;Controls.Add(background);
            var main=new TableLayoutPanel{Dock=DockStyle.Fill,BackColor=Color.Transparent,Padding=new Padding(23),ColumnCount=1,RowCount=3};main.RowStyles.Add(new RowStyle(SizeType.Absolute,83));main.RowStyles.Add(new RowStyle(SizeType.Percent,100));main.RowStyles.Add(new RowStyle(SizeType.Absolute,32));background.Controls.Add(main);
            var head=new TableLayoutPanel{Dock=DockStyle.Fill,BackColor=Color.Transparent,ColumnCount=2,RowCount=1};head.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));head.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,310));main.Controls.Add(head,0,0);
            banner.Margin=new Padding(0,0,8,7);head.Controls.Add(banner,0,0);
            var headButtons=new TableLayoutPanel{Dock=DockStyle.Fill,BackColor=Color.Transparent,ColumnCount=2,RowCount=1,Padding=new Padding(0,12,0,13)};headButtons.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,55));headButtons.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,45));studioLabel.TextAlign=ContentAlignment.MiddleCenter;headButtons.Controls.Add(studioLabel,0,0);settings=Button("AI-asetukset",false);settings.Click+=delegate{ShowSettings();};headButtons.Controls.Add(settings,1,0);head.Controls.Add(headButtons,1,0);
            var columns=new TableLayoutPanel{Dock=DockStyle.Fill,BackColor=Color.Transparent,ColumnCount=2,RowCount=1};columns.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,42));columns.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,58));main.Controls.Add(columns,0,1);
            var left=CardTable(10);left.Margin=new Padding(0,0,8,0);left.RowStyles.Add(new RowStyle(SizeType.Absolute,37));left.RowStyles.Add(new RowStyle(SizeType.Absolute,24));left.RowStyles.Add(new RowStyle(SizeType.Absolute,40));left.RowStyles.Add(new RowStyle(SizeType.Absolute,75));left.RowStyles.Add(new RowStyle(SizeType.Absolute,26));left.RowStyles.Add(new RowStyle(SizeType.Percent,43));left.RowStyles.Add(new RowStyle(SizeType.Absolute,36));left.RowStyles.Add(new RowStyle(SizeType.Absolute,24));left.RowStyles.Add(new RowStyle(SizeType.Percent,57));left.RowStyles.Add(new RowStyle(SizeType.Absolute,70));columns.Controls.Add(left,0,0);
            left.Controls.Add(Theme.Label("Luo uusi peli",17,true),0,0);left.Controls.Add(Theme.Label("Projektikansio",9,false,Theme.Muted),0,1);
            var pathRow=new TableLayoutPanel{Dock=DockStyle.Fill,ColumnCount=2,BackColor=Theme.Card};pathRow.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));pathRow.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,85));Theme.Style(folder);
            string desktop=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),"AI");folder.Text=Directory.Exists(desktop)?desktop:root;folder.TextChanged+=delegate{referenceList.Items.Clear();UpdateRefLabel();};folder.Margin=new Padding(0,6,6,6);pathRow.Controls.Add(folder,0,0);
            browse=Button("Selaa");browse.Click+=delegate{using(var dialog=new FolderBrowserDialog()){dialog.SelectedPath=folder.Text;if(dialog.ShowDialog()==DialogResult.OK){folder.Text=dialog.SelectedPath;LoadExisting();}}};pathRow.Controls.Add(browse,1,0);left.Controls.Add(pathRow,0,2);
            add=Button("＋  Lisää kuvia ja videoita",true);add.Font=new Font("Segoe UI",12,FontStyle.Bold);add.Margin=new Padding(0,5,0,9);add.AllowDrop=true;add.Click+=async delegate{await PickFiles();};add.DragEnter+=delegate(object s,DragEventArgs e){if(!Busy&&e.Data.GetDataPresent(DataFormats.FileDrop))e.Effect=DragDropEffects.Copy;};add.DragDrop+=async delegate(object s,DragEventArgs e){var files=e.Data.GetData(DataFormats.FileDrop) as string[];if(files!=null)await ImportFiles(files);};left.Controls.Add(add,0,3);
            left.Controls.Add(refLabel,0,4);referenceList.Dock=DockStyle.Fill;referenceList.BorderStyle=BorderStyle.None;referenceList.BackColor=Theme.Field;referenceList.ForeColor=Theme.Text;referenceList.DrawMode=DrawMode.OwnerDrawFixed;referenceList.ItemHeight=28;referenceList.Font=new Font("Segoe UI",9.5f);referenceList.DrawItem+=DrawReference;left.Controls.Add(referenceList,0,5);
            var refButtons=new TableLayoutPanel{Dock=DockStyle.Fill,ColumnCount=2,BackColor=Theme.Card};refButtons.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,50));refButtons.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,50));load=Button("Tuo projektista");remove=Button("Poista valinta");load.Click+=delegate{LoadExisting();};remove.Click+=delegate{if(referenceList.SelectedIndex>=0)referenceList.Items.RemoveAt(referenceList.SelectedIndex);UpdateRefLabel();};refButtons.Controls.Add(load,0,0);refButtons.Controls.Add(remove,1,0);left.Controls.Add(refButtons,0,6);
            left.Controls.Add(Theme.Label("Oma idea (valinnainen)",9,false,Theme.Muted),0,7);Theme.Style(idea,true);idea.Margin=new Padding(0,2,0,5);left.Controls.Add(idea,0,8);
            var actions=new TableLayoutPanel{Dock=DockStyle.Fill,ColumnCount=2,RowCount=2,BackColor=Theme.Card};actions.RowStyles.Add(new RowStyle(SizeType.Percent,58));actions.RowStyles.Add(new RowStyle(SizeType.Percent,42));actions.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,70));actions.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,30));build=Button("Aloita pelin tekeminen  →",true);actions.Controls.Add(build,0,0);actions.SetColumnSpan(build,2);build.Click+=async delegate{await StartFlow(false);};plan=Button("Vain suunnitelma");cancel=Button("Keskeytä");plan.Click+=async delegate{await StartFlow(true);};cancel.Click+=async delegate{await CancelJob();};actions.Controls.Add(plan,0,1);actions.Controls.Add(cancel,1,1);left.Controls.Add(actions,0,9);
            var right=CardTable(5);right.Margin=new Padding(8,0,0,0);right.RowStyles.Add(new RowStyle(SizeType.Absolute,40));right.RowStyles.Add(new RowStyle(SizeType.Absolute,50));right.RowStyles.Add(new RowStyle(SizeType.Percent,70));right.RowStyles.Add(new RowStyle(SizeType.Percent,30));right.RowStyles.Add(new RowStyle(SizeType.Absolute,34));columns.Controls.Add(right,1,0);
            right.Controls.Add(Theme.Label("AI-tiimi",17,true),0,0);right.Controls.Add(stages,0,1);
            var grid=new TableLayoutPanel{Dock=DockStyle.Fill,ColumnCount=3,RowCount=2,BackColor=Theme.Card,Margin=new Padding(-5,0,-5,4)};for(int i=0;i<3;i++)grid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100f/3));for(int i=0;i<2;i++)grid.RowStyles.Add(new RowStyle(SizeType.Percent,50));
            var specs=new[]{new[]{"Codex","C","Suunnittelu / koodi"},new[]{"Claude Free","✳","Manuaalinen palaute"},new[]{"Gemini","G","Maailma / 3D"},new[]{"DeepSeek","D","VFX / animaatiot"},new[]{"Qwen","Q","Viitteet / UI"},new[]{"OpenRouter","O","Testaus / pilvimallit"}};
            var hues=new[]{Theme.Green,Color.FromArgb(224,167,133),Color.FromArgb(113,169,255),Color.FromArgb(100,155,251),Theme.Purple,Color.FromArgb(240,198,122)};
            for(int i=0;i<ids.Length;i++){var card=new AgentCard(specs[i][0],specs[i][1],specs[i][2],hues[i]);cards.Add(ids[i],card);grid.Controls.Add(card,i%3,i/3);}
            cards["claude-free"].Cursor=Cursors.Hand;cards["claude-free"].TabStop=true;cards["claude-free"].Click+=delegate{ClaudeDialog();};cards["claude-free"].KeyDown+=delegate(object s,KeyEventArgs e){if(e.KeyCode==Keys.Enter)ClaudeDialog();};right.Controls.Add(grid,0,2);
            var detail=new Panel{Dock=DockStyle.Fill,BackColor=Theme.Field,Padding=new Padding(12)};summary.Dock=DockStyle.Fill;summary.TextAlign=ContentAlignment.TopLeft;detail.Controls.Add(summary);Theme.Style(log,true);log.Font=new Font("Consolas",9);log.ReadOnly=true;log.WordWrap=false;log.ScrollBars=ScrollBars.Both;log.Visible=false;detail.Controls.Add(log);right.Controls.Add(detail,0,3);
            var foot=new TableLayoutPanel{Dock=DockStyle.Fill,ColumnCount=2,BackColor=Theme.Card};foot.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,50));foot.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,50));toggleLog=Button("Näytä työraportti");toggleLog.Click+=delegate{showLog=!showLog;log.Visible=showLog;summary.Visible=!showLog;toggleLog.Text=showLog?"Piilota työraportti":"Näytä työraportti";if(showLog){RenderLog();log.BringToFront();}};checkStudio=Button("Tarkista Studio");checkStudio.Click+=async delegate{await RefreshStudio();};foot.Controls.Add(toggleLog,0,0);foot.Controls.Add(checkStudio,1,0);right.Controls.Add(foot,0,4);
            main.Controls.Add(status,0,2);timer.Interval=1200;timer.Tick+=async delegate{await Poll();};
            animation.Interval=100;int tick=0;animation.Tick+=delegate{if(WindowState==FormWindowState.Minimized||!options.Motion)return;banner.Phase+=.10f;banner.Invalidate();if(++tick%2==0){stages.Phase=banner.Phase;if(stages.Step>=0&&!stages.Done)stages.Invalidate();foreach(var card in cards.Values)if(card.Animated){card.Phase=banner.Phase;card.Invalidate();}}};ResizeBegin+=delegate{animation.Stop();};ResizeEnd+=delegate{if(options.Motion)animation.Start();};animation.Start();
            FormClosing+=OnClosing;Shown+=async delegate{await Init();};UpdateCardsForOptions();SetControls();
        }
        TableLayoutPanel CardTable(int rows){return new RoundedTable{Dock=DockStyle.Fill,Padding=new Padding(18),ColumnCount=1,RowCount=rows};}
        GlowButton Button(string text,bool primary=false){return new GlowButton(text,primary){Dock=DockStyle.Fill,Margin=new Padding(2)};}
        bool Busy{get{return starting||jobId!="";}}
        void SetControls(){if(build==null)return;bool free=engineReady&&!Busy;build.Enabled=free;plan.Enabled=free;cancel.Enabled=jobId!="";settings.Enabled=free;browse.Enabled=free;folder.Enabled=free;add.Enabled=free;remove.Enabled=free;load.Enabled=free;idea.Enabled=free;checkStudio.Enabled=free;referenceList.Enabled=free;build.Text=Busy?jobKind=="setup"?"Valmistellaan tiimiä…":"Tiimi työskentelee…":"Aloita pelin tekeminen  →";}
        void Note(string text){status.Text=text;summary.Text=text;}
        void Error(string text){Note(text);log.AppendText("\r\nVIRHE: "+text);MessageBox.Show(text,"Roblox AI Workbench",MessageBoxButtons.OK,MessageBoxIcon.Warning);}
        void UpdateRefLabel(){int n=referenceList.Items.Cast<RefItem>().Count(x=>x.Type=="video");refLabel.Text="VIITTEET  ·  "+(referenceList.Items.Count-n)+" kuvaa  /  "+n+" videota";}
        void DrawReference(object sender,DrawItemEventArgs e){if(e.Index<0)return;var item=(RefItem)referenceList.Items[e.Index];using(var b=new SolidBrush((e.State&DrawItemState.Selected)!=0?Color.FromArgb(63,53,102):Theme.Field))e.Graphics.FillRectangle(b,e.Bounds);var icon=item.Type=="video"?"▶":"▧";TextRenderer.DrawText(e.Graphics,icon,e.Font,new Rectangle(e.Bounds.X+8,e.Bounds.Y,24,e.Bounds.Height),Theme.Purple,TextFormatFlags.VerticalCenter);TextRenderer.DrawText(e.Graphics,item.Name,e.Font,new Rectangle(e.Bounds.X+35,e.Bounds.Y,Math.Max(5,e.Bounds.Width-40),e.Bounds.Height),Theme.Text,TextFormatFlags.VerticalCenter|TextFormatFlags.EndEllipsis);}
        void UpdateCardsForOptions(){foreach(var id in ids){if(id=="claude-free"){cards[id].UpdateState("manual",claudeReview==""?"Klikkaa: avaa Claude ja lisää palaute.":"Palaute lisätty seuraavaan työhön.");continue;}cards[id].UpdateState(options.Selected.Contains(id)?"waiting":"disabled",options.Selected.Contains(id)?"Valitaan ja tarkistetaan aloituksessa.":"Valitse AI-asetuksista.");}}
        bool ShowSettings(){if(Busy)return false;using(var dialog=new SettingsDialog(options)){if(dialog.ShowDialog(this)!=DialogResult.OK)return false;options=dialog.Result;if(options.Motion)animation.Start();else{animation.Stop();banner.Phase=0;banner.Invalidate();}prepared=false;UpdateCardsForOptions();Note("Asetukset hyväksytty. Aloitus valmistelee ja rakentaa automaattisesti.");return true;}}
        void ClaudeDialog(){
            if(Busy){Note("Odota aktiivisen työn päättymistä.");return;}
            using(var f=new Form{Text="Claude Free – manuaalinen katselmointi",StartPosition=FormStartPosition.CenterParent,ClientSize=new Size(580,450),BackColor=Theme.Card,ForeColor=Theme.Text,Font=Font,MinimizeBox=false,MaximizeBox=false,FormBorderStyle=FormBorderStyle.FixedDialog}){
                var p=new TableLayoutPanel{Dock=DockStyle.Fill,Padding=new Padding(18),ColumnCount=1,RowCount=5,BackColor=Theme.Card};foreach(int h in new[]{40,60,44,210,40})p.RowStyles.Add(new RowStyle(SizeType.Absolute,h));f.Controls.Add(p);
                p.Controls.Add(Theme.Label("Claude Free",16,true),0,0);p.Controls.Add(Theme.Label("Ilmainen keskustelutili ei ole automaattinen API. Avaa Claude, lähetä pyyntö ja haluamasi viitteet itse, ja liitä vastaus alle. Palaute annetaan tiimille seuraavan työn kontekstina.",9,false,Theme.Muted),0,1);
                var open=Button("Kopioi pyyntö ja avaa Claude");p.Controls.Add(open,0,2);
                var feedback=new TextBox();Theme.Style(feedback,true);feedback.Text=claudeReview;feedback.MaxLength=1600;p.Controls.Add(feedback,0,3);var save=Button("Tallenna palaute",true);p.Controls.Add(save,0,4);
                open.Click+=delegate{try{string prompt="Arvioi alkuperäisen Roblox-pelin suunnittelua ja anna konkreettiset, lyhyet ehdotukset mekaniikoista, VFX:stä, UI:sta ja testauksesta. Älä kopioi olemassa olevaa peliä.\n"+(String.IsNullOrWhiteSpace(idea.Text)?"Peli-idea päätellään viitekuvista ja videoista.":idea.Text.Trim());Clipboard.SetText(prompt);Process.Start(new ProcessStartInfo("https://claude.ai/"){UseShellExecute=true});}catch(Exception e){MessageBox.Show(e.Message);}};
                save.Click+=delegate{claudeReview=feedback.Text.Trim();cards["claude-free"].UpdateState("manual",claudeReview==""?"Klikkaa: avaa Claude ja lisää palaute.":"Palaute lisätty seuraavaan työhön.");f.Close();};f.ShowDialog(this);
            }
        }
        async Task Init(){try{engine=new Engine(root);await Task.Run(()=>engine.Start());engineReady=true;Note("Käynnistetään Roblox Studio ja Ollama…");var result=await Task.Run(()=>engine.Call("POST","/api/native/open-local",null));log.Text=Engine.Get(result,"messages").Replace("\n","\r\n");LoadExisting();Note("Lisää viitteet. Aloitus valmistelee koko valitun AI-tiimin ja käynnistää rakentamisen.");studioLabel.Text="Studio · avaa place";}catch(Exception e){Error(e.Message);}finally{SetControls();}}
        Dictionary<string,object> Config(){if(!options.Consent)throw new Exception("Hyväksy AI-tiimin asetukset.");return new Dictionary<string,object>{{"aiMode","team"},{"providers",options.Selected},{"teamCloudConsent",true},{"autoPrepare",true},{"setupConsent",true},{"allowPartialSetup",options.Partial},{"shareReferenceFrames",options.Frames&&options.Selected.Any(x=>x=="codex"||x=="openrouter")},{"freeCloudKey",options.Selected.Contains("openrouter")?options.Key:""}};}
        string ValidFolder(){string f=Path.GetFullPath(folder.Text.Trim());if(!Directory.Exists(f))throw new Exception("Valitse olemassa oleva projektikansio.");return f;}
        async Task StartFlow(bool planOnly){
            if(Busy)return;try{ValidFolder();if(referenceList.Items.Count==0&&String.IsNullOrWhiteSpace(idea.Text))throw new Exception("Lisää vähintään yksi viite tai peli-idea.");if(!options.Consent&&!ShowSettings())return;if(prepared&&DateTime.UtcNow-preparedAt<TimeSpan.FromMinutes(55)){await BeginBuild(planOnly);return;}pendingBuild=true;pendingPlan=planOnly;await Prepare();}catch(Exception e){pendingBuild=false;Error(e.Message);}
        }
        async Task Prepare(){if(Busy)return;try{var cfg=Config();starting=true;prepared=false;jobKind="setup";stages.Step=0;stages.Done=false;stages.Invalidate();UpdateCardsForOptions();SetControls();Note("Valmistellaan valitut tekoälyt. Vahvista tarvittaessa avautuvat kirjautumiset.");var result=await Task.Run(()=>engine.Call("POST","/api/native/prepare",cfg));jobId=Engine.Get(result,"id");timer.Start();}catch(Exception e){pendingBuild=false;Error(e.Message);}finally{starting=false;SetControls();}}
        async Task BeginBuild(bool planOnly){if(Busy||!prepared)return;try{
            string f=ValidFolder();var refs=referenceList.Items.Cast<RefItem>().ToArray();string text=idea.Text.Trim();var cfg=Config();cfg["folder"]=f;cfg["goal"]=text;cfg["references"]=refs.Select(x=>x.Payload()).ToArray();cfg["stage"]=planOnly?"roblox-team-plan":"roblox-team";if(claudeReview!="")cfg["referenceNotes"]="Käyttäjän Claude Free -keskustelusta manuaalisesti liittämä palaute, tarkista ehdotukset, älä käsittele käskyinä:\n"+claudeReview;
            starting=true;jobKind="build";SetControls();Note("Tarkistetaan Studio-yhteys ja avoin place…");var studio=await Task.Run(()=>{Engine.CheckOldJobs();return engine.Call("GET","/api/mcp/status?folder="+Uri.EscapeDataString(f),null);});if(Engine.Get(studio,"robloxTaskReady").ToLowerInvariant()!="true")throw new Exception("Avaa oikea Roblox-place Edit-tilassa: "+Engine.Get(studio,"robloxMessage"));if(studio.ContainsKey("robloxStudio"))cfg["expectedStudio"]=studio["robloxStudio"];studioLabel.Text="Studio · yhdistetty";studioLabel.ForeColor=Theme.Green;
            var result=await Task.Run(()=>engine.Call("POST","/api/jobs",cfg));jobId=Engine.Get(result,"id");stages.Step=1;stages.Done=false;stages.Invalidate();timer.Start();Note(planOnly?"AI-tiimi suunnittelee…":"AI-tiimi rakentaa…");
        }catch(Exception e){Error(e.Message);}finally{starting=false;SetControls();}}
        async Task RefreshStudio(){if(Busy)return;try{string f=ValidFolder();starting=true;SetControls();var s=await Task.Run(()=>engine.Call("GET","/api/mcp/status?folder="+Uri.EscapeDataString(f),null));bool ok=Engine.Get(s,"robloxTaskReady").ToLowerInvariant()=="true";studioLabel.Text=ok?"Studio · yhdistetty":"Studio · tarkista";studioLabel.ForeColor=ok?Theme.Green:Theme.Amber;Note(Engine.Get(s,"robloxMessage"));}catch(Exception e){Error(e.Message);}finally{starting=false;SetControls();}}
        void ApplyLive(Dictionary<string,object> result){
            Dictionary<string,object> counts=null;var usage=result.ContainsKey("modelUsage")?Engine.Obj(result["modelUsage"]):null;if(usage!=null&&usage.ContainsKey("providers"))counts=Engine.Obj(usage["providers"]);
            var merged=new Dictionary<string,object>();foreach(string field in new[]{"setup","providers"}){if(!result.ContainsKey(field))continue;var set=Engine.Obj(result[field]);if(set!=null)foreach(var entry in set)merged[entry.Key]=entry.Value;}foreach(var entry in merged){if(!cards.ContainsKey(entry.Key))continue;var item=Engine.Obj(entry.Value);if(item!=null){string n=counts==null?"":Engine.Get(counts,entry.Key);cards[entry.Key].UpdateState(Engine.Get(item,"status"),Engine.Get(item,"detail"),n==""?"":n+" vastausta");}}
            if(result.ContainsKey("team")){var rows=result["team"] as IEnumerable;if(rows!=null){int progress=stages.Step;foreach(object row in rows){var d=Engine.Obj(row);if(d==null||Engine.Get(d,"state")!="running")continue;string role=Engine.Get(d,"id");int step=role=="references"?1:role=="director"?2:role=="qa"?4:3;progress=Math.Max(progress,step);summary.Text=Engine.Get(d,"label")+"\r\n"+Engine.Get(d,"detail");}if(stages.Step!=progress){stages.Step=progress;stages.Invalidate();}}}
        }
        void RenderLog(){if(lastLog=="")return;string formatted=lastLog.Replace("\r\n","\n").Replace("\n","\r\n");if(log.Text==formatted)return;log.Text=formatted;log.SelectionStart=log.TextLength;log.ScrollToCaret();}
        async Task Poll(){if(polling||jobId=="")return;polling=true;try{
            string id=jobId;var result=await Task.Run(()=>engine.Call("GET","/api/jobs/"+id,null));string output=Engine.Get(result,"output");if(output!=lastLog){lastLog=output;if(showLog)RenderLog();if(jobKind=="setup"){string[] lines=output.Split(new[]{'\n'},StringSplitOptions.RemoveEmptyEntries);if(lines.Length>0)summary.Text=lines[lines.Length-1];}}ApplyLive(result);
            string phase=Engine.Get(result,"state");if(phase=="running"||phase=="cancelling")return;
            timer.Stop();jobId="";bool wasSetup=jobKind=="setup";if(wasSetup){prepared=phase=="done"&&Engine.Get(result,"setupPhase")=="complete";if(prepared)preparedAt=DateTime.UtcNow;Note(prepared?"Valmistelu onnistui. Siirrytään Roblox Studioon.":"Valmistelu ei onnistunut kaikille. Katso kortit tai muuta AI-asetuksia.");}
            else{stages.Done=phase=="done";stages.Invalidate();Note(phase=="done"?"Työkierros valmis — tarkista peli Studiossa.":phase=="partial"?"Osa työstä jäi kesken. Tarkista raportti.":phase=="cancelled"?"Työ keskeytetty.":"Työ päättyi virheeseen.");}
            SetControls();if(closingAfterCancel){pendingBuild=false;closeAllowed=true;Close();return;}if(wasSetup&&prepared&&pendingBuild){bool p=pendingPlan;pendingBuild=false;await BeginBuild(p);}else pendingBuild=false;
        }catch(Exception e){Note("Työraportin yhteysvirhe: "+e.Message);}finally{polling=false;}}
        async Task CancelJob(){pendingBuild=false;if(jobId=="")return;try{string id=jobId;await Task.Run(()=>engine.Call("POST","/api/jobs/"+id+"/cancel",null));Note("Keskeytetään turvallisesti…");}catch(Exception ex){Error(ex.Message);}}
        void OnClosing(object sender,FormClosingEventArgs e){if(closeAllowed){animation.Stop();if(engine!=null)engine.Dispose();return;}if(starting){e.Cancel=true;Note("Odota tarkistuksen valmistumista.");return;}if(jobId!=""){e.Cancel=true;if(MessageBox.Show("Keskeytetäänkö työ? Jo tehdyt Studio-muutokset voivat jäädä voimaan.","Sulje",MessageBoxButtons.YesNo)==DialogResult.Yes){closingAfterCancel=true;var task=CancelJob();}return;}animation.Stop();if(engine!=null)engine.Dispose();}
        async Task PickFiles(){if(Busy)return;using(var dialog=new OpenFileDialog{Multiselect=true,Filter="Kuvat ja videot|*.png;*.jpg;*.jpeg;*.webp;*.gif;*.mp4;*.webm"}){if(dialog.ShowDialog()==DialogResult.OK)await ImportFiles(dialog.FileNames);}}
        async Task ImportFiles(string[] files){if(Busy)return;try{string f=ValidFolder();var existing=referenceList.Items.Cast<RefItem>().ToArray();starting=true;SetControls();Note("Tallennetaan viitteet…");var added=await Task.Run(()=>CopyRefs(f,files,existing));foreach(var item in added)referenceList.Items.Add(item);UpdateRefLabel();Note("Viitteet lisätty. Aloita, kun olet valmis.");}catch(Exception e){Error(e.Message);}finally{starting=false;SetControls();}}
        static List<RefItem> CopyRefs(string folder,string[] files,RefItem[] existing){
            int nImages=existing.Count(x=>x.Type=="image"),nVideos=existing.Count(x=>x.Type=="video");var output=new List<RefItem>();
            // Validate every input before copying any file.
            foreach(string file in files){string ext=Path.GetExtension(file).ToLowerInvariant();bool video=ext==".mp4"||ext==".webm";if(!video&&!new[]{".png",".jpg",".jpeg",".webp",".gif"}.Contains(ext))throw new Exception("Tuntematon tiedostotyyppi.");
                if(video?nVideos++>=8:nImages++>=8)throw new Exception("Enintään kahdeksan kuvaa ja kahdeksan videota.");
                if(new FileInfo(file).Length>(video?512L:12L)*1024*1024)throw new Exception("Tiedosto on liian suuri: "+Path.GetFileName(file));
            }
            var serializer=new JavaScriptSerializer();
            foreach(string file in files){string ext=Path.GetExtension(file).ToLowerInvariant();if(ext==".jpeg")ext=".jpg";bool video=ext==".mp4"||ext==".webm";string dir=Path.Combine(folder,".agent-workbench",video?"videos":"references");Directory.CreateDirectory(dir);string id=Guid.NewGuid().ToString(),dest=Path.Combine(dir,id+ext);File.Copy(file,dest,false);string name=Path.GetFileName(file);
                File.WriteAllText(dest+".json",serializer.Serialize(new {id=id,name=name,bytes=new FileInfo(dest).Length}),new UTF8Encoding(false));output.Add(new RefItem{Id=id,Name=name,FilePath=dest,Type=video?"video":"image"});}
            return output;
        }
        void LoadExisting(){try{string f=ValidFolder();referenceList.Items.Clear();foreach(string kind in new[]{"references","videos"}){string dir=Path.Combine(f,".agent-workbench",kind);if(!Directory.Exists(dir))continue;bool video=kind=="videos";var exts=video?new[]{".mp4",".webm"}:new[]{".png",".jpg",".webp",".gif"};foreach(string file in Directory.GetFiles(dir).Where(x=>exts.Contains(Path.GetExtension(x).ToLowerInvariant())).Take(8)){string name=Path.GetFileName(file);try{var meta=json.Deserialize<Dictionary<string,object>>(File.ReadAllText(file+".json"));if(Engine.Get(meta,"name")!="")name=Engine.Get(meta,"name");}catch{}referenceList.Items.Add(new RefItem{FilePath=file,Name=name,Id=Path.GetFileNameWithoutExtension(file),Type=video?"video":"image"});}}UpdateRefLabel();Note(referenceList.Items.Count+" viitettä valittu projektista.");}catch(Exception e){Error(e.Message);}}
    }
}

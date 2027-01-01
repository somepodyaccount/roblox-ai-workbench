> **Historiallinen päivitysohje.** Tämä kuvaa alkuperäisen yksityisen 2.0.1-päivityksen. Julkisen lähdekoodipaketin yleinen rakennusohje on README.md-tiedostossa. Älä käytä alla kuvattua vanhan version asennuskulkua tämän paketin asentamiseen.

# Roblox AI Workbench Studio 2.0.1 — natiivi Windows-sovellus

C# Windows Forms -käyttöliittymä, ei selainta tai WebView'ta. Olemassa oleva paikallinen Roblox MCP -taustamoottori toimii taustalla yksityisenä Node.js-prosessina satunnaisessa loopback-portissa. 

## Asennus

1. Keskeytä aktiivinen työ ja sulje edellinen natiivi Workbench.
2. Pura ZIP erilliseen kansioon ja suorita **ASENNA-TYOPOYTA.cmd**. Se kääntää C#-sovelluksen Windowsin .NET Framework -kääntäjällä, ajaa taustamoottorin testit ja päivittää saman projektin Roblox-AI-Workbench.exe:n ja native-engine-kansion. Viitteet ja selainversion tiedostot säilyvät. Työpöydän aikaisempi pikakuvake avaa uuden version.
3. Sovelluksen otsikko on **Roblox AI Workbench — Studio 2.0.1**. Jo asennetut Studio ja Ollama yritetään käynnistää automaattisesti. Valitse Studiossa oikea place Edit-tilassa.
4. Lisää tai raahaa kuvat ja videot, tai tuo ne valitusta projektikansiosta. Oma idea on valinnainen.
5. Paina **Aloita pelin tekeminen**. Ensimmäisellä kerralla avautuu AI-asetukset: valitse tekijät, hyväksy asennukset/kirjautumiset/tilikiintiöt ja syötä halutessasi uusi OpenRouter-avain. Oletuksena OpenRouter on pois päältä, avain ei ole pakollinen. Kun valmistelu onnistuu, sama aloitus jatkaa automaattisesti rakentamiseen. Jos valittu malli ei toimi, voit valita AI-asetuksissa jatkamisen valmiilla tekijöillä.
6. Työraportti on oletuksena piilotettu. Natiivisovellus näyttää todelliset tilat ja onnistuneet AI-vastaukset kortteina. Värillinen vaihejana kertoo työvaiheesta. Taustan liike ja painikkeiden hover-animaatiot on toteutettu WinForms-kenttien omalla piirtämisellä.
7. **Claude Free** -kortti on manuaalinen. Se avaa käyttäjän pyynnöstä tavallisen Claude-keskustelun, kopioi kysymyksen leikepöydälle ja antaa liittää oikean vastauksen tiimin seuraavan työn kontekstiksi. Sovellus ei suorita Claude Codea, ei käytä epävirallista Claude-keskustelurajapintaa eikä merkitse Claudea automaattiseksi agentiksi. Anthropic käsittelee kuluttajatilit ja Claude API:n erillisinä tuotteina. Pelimekaniikan automaattinen toteutus siirtyy Codexille, Geminille, OpenRouterille tai Qwenille sen mukaan, mitkä ovat käytettävissä. 
8. Pilvikäyttö ei osta tilausta tai krediittejä. Kirjautumisten vahvistukset ja OpenRouter-avaimen hankinta tehdään käyttäjän omilla tileillä. FFmpeg tarvitaan videoihin, Node.js ja .NET Framework käynnistykseen, Ollama sekä Studio on oltava asennettu. Gemini-kirjautumisen jälkeen kirjoita /quit, jos sen ikkuna jää auki. Sovellus ei julkaise Roblox-peliä automaattisesti.

## Varmennus

55 automatisoitua taustamoottorin testiä läpäistiin, mukaan lukien Claude Coden estäminen natiivin valmistelu- ja rakennusreiteiltä, uusi pelimekaniikan tekijän valinta sekä vanhat MCP-regressiot. C#-käännöstä tai animaatioiden ulkoasua ei voitu renderöidä tässä Linux-ympäristössä. Windows-asennus kääntää EXE:n ensimmäiseksi ja pysähtyy virheen sattuessa. Tämä on natiivin Roblox-työnkulun käyttöliittymäpäivitys, ei selainversion Sovellukset/Tulot/Blender-välilehtien porttaus.

## Suorituskykykorjaus 2.0.1

Koko ikkunan aikaisempi 25 FPS:n uudelleenpiirto on poistettu. Taustagradiendi lasketaan kerran pieneen välimuistikuvaan. Näkyvän otsikkoalueen animoitua hehkua piirretään 10 FPS ja työskenteleviä kortteja enintään 5 FPS; muu ikkuna säilyy staattisena. Kortti päivittyy tilaeron perusteella, piilotettua työraporttia ei maalata eikä muotoilla, ja animaatio pysähtyy pienennetyssä ikkunassa tai koon muuttamisen ajaksi. AI-asetuksissa animaatiot voi poistaa käytöstä. Windowsin suorituskykymittausta tai visuaalista varmennusta ei ole tehty Linux-ympäristössä.

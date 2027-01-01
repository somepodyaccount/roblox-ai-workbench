'use strict';
// Accept only small, recognizable image bytes; never turn a model-supplied
// URL or path into a file read. At most two sampled frames per peer review.
function referenceImages(samples){
 const output=[];
 for(const raw of Array.isArray(samples)?samples:[]){
  if(output.length>=2)break;
  if(typeof raw!=='string'||raw.length>Math.ceil(2*1024*1024/3)*4||!/^[-A-Za-z0-9+/=]+$/.test(raw))continue;
  const bytes=Buffer.from(raw,'base64');
  if(bytes.length>2*1024*1024||bytes.length<12)continue;
  const mime=bytes[0]===255&&bytes[1]===216&&bytes[2]===255?'image/jpeg':bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'image/png':'';
  if(!mime)continue;
  output.push({mime,extension:mime==='image/png'?'png':'jpg',data:bytes.toString('base64')});
 }
 return output;
}
module.exports={referenceImages};

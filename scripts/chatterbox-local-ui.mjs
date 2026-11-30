// Development desktop UI. The server binds ONLY to IPv4 loopback. It never
// downloads a model or exposes a LAN/public API. Start from a local checkout.
import {createServer} from "node:http";
import {randomBytes,timingSafeEqual} from "node:crypto";
import {readFile} from "node:fs/promises";
import {fileURLToPath,pathToFileURL} from "node:url";
import {parseArgs} from "node:util";
import {startChatterbox} from "./chatterbox-client.mjs";
import {createChatterboxEngine,renderChatterboxPerformance,encodeWav} from "../src/audio.mjs";

const template=await readFile(new URL("../src/chatterbox-local.html",import.meta.url),"utf8");
const equal=(a,b)=>typeof a==="string"&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));

async function bodyJSON(req){
  const chunks=[];let size=0;
  for await(const chunk of req){
    size+=chunk.length;
    if(size>8192)throw Error("Request exceeds 8 KiB");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export async function startLocalSpeechUI(client,{port=0}={}){
  const response=await client.request({action:"capabilities"});
  if(!response?.ok)throw Error("Could not read worker capabilities");
  const features=response.capabilities;
  const token=randomBytes(32).toString("hex");
  const nonce=randomBytes(18).toString("base64");
  let busy=false,closing=false,origin,host;
  const server=createServer(async(req,res)=>{
    const send=(status,type,data,headers={})=>{
      if(res.destroyed)return;
      res.writeHead(status,{"Content-Type":type,"Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer","X-Frame-Options":"DENY",...headers});
      res.end(data);
    };
    const json=(status,data)=>send(status,"application/json; charset=utf-8",JSON.stringify(data));
    if(req.headers.host!==host)return json(403,{error:"Only the local address is permitted."});
    if(req.method==="GET"&&req.url==="/"){
      const html=template.replaceAll("__LOCAL_TOKEN__",token).replaceAll("__LOCAL_NONCE__",nonce);
      return send(200,"text/html; charset=utf-8",html,{"Content-Security-Policy":"default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'unsafe-inline'; connect-src 'self'; media-src blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"});
    }
    if(req.method==="GET"&&req.url==="/capabilities"){
      if(!equal(req.headers["x-local-token"],token))return json(403,{error:"Invalid local session"});
      return json(200,{features,metadata:client.metadata});
    }
    if(req.method!=="POST"||req.url!=="/synthesize")return json(404,{error:"Not found"});
    if(req.headers.origin!==origin||!equal(req.headers["x-local-token"],token))
      return json(403,{error:"Invalid local session"});
    if(!/^application\/json(?:;|$)/i.test(req.headers["content-type"]||""))return json(415,{error:"JSON required"});
    if(closing||busy)return json(409,{error:"The model is busy. Try again when generation finishes."});
    busy=true;
    try{
      const payload=await bodyJSON(req);
      if(!payload||typeof payload!=="object"||Array.isArray(payload)||Object.keys(payload).some(k=>!["text","settings"].includes(k)))throw Error("Invalid request fields");
      if(payload.settings!==undefined&&(!payload.settings||typeof payload.settings!=="object"||Array.isArray(payload.settings)))throw Error("Invalid settings");
      const engine=createChatterboxEngine(features,body=>client.request(body),payload.settings||{});
      const start=performance.now();
      const result=await renderChatterboxPerformance(engine,payload.text,engine.voices[0]);
      const wav=encodeWav(result.pieces,result.sampleRate,result.gapSeconds);
      send(200,"audio/wav",Buffer.from(await wav.arrayBuffer()),{"X-Generation-Seconds":((performance.now()-start)/1000).toFixed(2),"X-Audio-Seconds":(result.pieces[0].length/result.sampleRate).toFixed(2)});
    }catch(error){json(400,{error:error.message||"Local generation failed"});}
    finally{busy=false;}
  });
  server.requestTimeout=30000;server.headersTimeout=10000;
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(port,"127.0.0.1",resolve);});
  host="127.0.0.1:"+server.address().port;
  origin="http://"+host;
  return {url:origin,async close(){closing=true;await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}};
}

async function main(){
  const {values}=parseArgs({options:{model:{type:"string",default:"nano"},models:{type:"string"},reference:{type:"string"},device:{type:"string",default:"cpu"},port:{type:"string",default:"8765"},python:{type:"string"}}});
  const port=Number(values.port);
  if(!Number.isInteger(port)||port<0||port>65535)throw Error("Invalid port");
  console.log("Loading installed local model:",values.model);
  const client=await startChatterbox({variant:values.model,models:values.models,reference:values.reference,device:values.device,python:values.python});
  try{
    const ui=await startLocalSpeechUI(client,{port});
    console.log("Open "+ui.url+" in your browser. Press Ctrl+C to stop.");
    let closing=false;
    const stop=async()=>{if(closing)return;closing=true;try{await ui.close();}finally{await client.close();}};
    process.once("SIGINT",stop);process.once("SIGTERM",stop);
  }catch(error){await client.close();throw error;}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(error=>{console.error(error.message);process.exitCode=1;});

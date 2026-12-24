const http=require('node:http');const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'public');
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json'};
const server=http.createServer((req,res)=>{
  if(req.url==='/healthz'){res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify({ok:true,app:'NEON REBORN'}));}
  if(req.url==='/api/payment/status'){res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify({enabled:false,reason:'Merchant gateway and persistent wallet database are not configured yet.'}));}
  let pathname=decodeURIComponent((req.url||'/').split('?')[0]);if(pathname==='/')pathname='/index.html';
  const file=path.normalize(path.join(root,pathname));if(!file.startsWith(root)){res.writeHead(403);return res.end('Forbidden');}
  fs.readFile(file,(err,data)=>{if(err){res.writeHead(404);return res.end('Not found');}res.writeHead(200,{'content-type':types[path.extname(file)]||'application/octet-stream','cache-control':'no-cache'});res.end(data);});
});
const port=process.env.PORT||3000;server.listen(port,'0.0.0.0',()=>console.log('NEON REBORN listening on '+port));
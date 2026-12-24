const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const { io } = require('socket.io-client');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    s.on('error', reject);
  });
}
function connect(url) {
  return new Promise((resolve, reject) => {
    const s = io(url, { transports:['websocket'], reconnection:false, timeout:5000 });
    s.once('connect', () => resolve(s));
    s.once('connect_error', reject);
  });
}
function event(socket, name, timeout=5000) {
  return new Promise((resolve, reject) => {
    const timer=setTimeout(()=>{socket.off(name, handler);reject(new Error('Timed out waiting for '+name));},timeout);
    function handler(data){clearTimeout(timer);resolve(data);}
    socket.once(name,handler);
  });
}
function ack(socket,name,data) {
  return new Promise((resolve,reject)=>socket.emit(name,data,result=>result?.ok?resolve(result):reject(new Error(result?.error||name+' failed'))));
}

test('PB EBA serves health and runs a 2-player online TDM lifecycle', async t => {
  const port=await freePort();
  const child=spawn(process.execPath,['server.js'],{cwd:path.join(__dirname,'..'),env:{...process.env,PORT:String(port)},stdio:'ignore'});
  const sockets=[];
  t.after(async()=>{for(const s of sockets)s.disconnect();child.kill('SIGTERM');});
  const base='http://127.0.0.1:'+port;
  let ready=false;
  for(let i=0;i<50;i++){
    try{const r=await fetch(base+'/healthz');if(r.ok){const j=await r.json();assert.equal(j.ok,true);ready=true;break;}}catch{}
    await new Promise(r=>setTimeout(r,100));
  }
  assert.equal(ready,true,'server health endpoint did not become ready');
  const html=await fetch(base+'/');assert.equal(html.status,200);assert.match(await html.text(),/PB EBA/);
  const a=await connect(base),b=await connect(base);sockets.push(a,b);
  const created=await ack(a,'room:create',{name:'Alpha',roomName:'Smoke Test',mode:'tdm'});
  assert.equal(created.room.players,1);
  const joinedPromise=event(a,'room:state');
  const joined=await ack(b,'room:join',{id:created.room.id,name:'Bravo'});
  assert.equal(joined.players.length,2);
  await joinedPromise;
  const readyPromise=event(a,'room:state');
  b.emit('player:ready',true);
  const state=await readyPromise;assert.equal(state.players.find(x=>x.id===b.id).ready,true);
  const startedA=event(a,'match:started'),startedB=event(b,'match:started');
  await ack(a,'match:start');
  const [ma,mb]=await Promise.all([startedA,startedB]);
  assert.equal(ma.room.mode,'tdm');assert.equal(mb.players.length,2);
});

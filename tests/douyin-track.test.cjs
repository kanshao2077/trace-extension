const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const { parseData, findItem, candidates, readFile } = require('../extension/src/douyin.js');
const id = '7664088717505662271';
const audio = 'https://v9-web.douyinvod.com/media-audio/test';
const other = audio + '-neighbour';
const detail = { aweme_id: id, desc: '完整作品', video: { duration: 1200000,
  bit_rate_audio: [{ audio_meta: { url_list: { main_url: audio } } }] },
  music: { play_url: { url_list: [other] } } };

test('按长整型作品 ID 绑定音轨：忽略背景音乐、邻居和无标识的预加载资源', () => {
  const data = parseData(encodeURIComponent(JSON.stringify({ items: [
    detail, { ...detail, aweme_id: '7664088717505662272' },
  ] }).replace('"' + id + '"', id)));
  const item = findItem(data, id);
  assert.equal(item.aweme_id, id);
  assert.deepEqual(candidates(item, id, [other]), [{url: audio, size: 0, kind: 'audio'}]);
  assert.deepEqual(candidates(data.items[1], id, [other, audio + '?aweme_id=123']), []);
  assert.equal(candidates(null, id, [audio + '?aweme_id=' + id])[0].kind, 'audio');
});

function box(name, body) {
  const bytes = Buffer.alloc(8 + body.length);
  bytes.writeUInt32BE(bytes.length); bytes.write(name, 4); body.copy(bytes, 8);
  return bytes;
}
function container(duration = 1200, type = 'soun') {
  const handler = Buffer.alloc(12); handler.write(type, 8);
  const header = Buffer.alloc(24); header.writeUInt32BE(1000,12); header.writeUInt32BE(duration * 1000,16);
  return Buffer.concat([box('moov', box('trak', box('mdia', Buffer.concat([
    box('mdhd', header), box('hdlr', handler),
  ])))), box('mdat', Buffer.alloc(700000))]);
}

test('部分 HTTP 响应、截断文件、时长不匹配和无音频轨都不会通过', async () => {
  const track = {kind:'audio',url:audio};
  for (const response of [
    new Response(container(), {status:206}),
    new Response(container().subarray(0,300)),
    new Response(container(10)),
    new Response(container(1200,'vide')),
  ]) await assert.rejects(readFile(response, track, 1200), /DOUYIN_INCOMPLETE_MEDIA/);
});

async function runLinkIntegration(useWorkData) {
  // Optionally exercise a real encoded 20-minute M4A instead of the ISO box fixture.
  const mediaBytes = process.env.TRACE_LONG_M4A ? fs.readFileSync(process.env.TRACE_LONG_M4A) : container();
  const sha = bytes => createHash('sha256').update(bytes).digest('hex');
  const base = path.join(__dirname,'../extension');
  const startUrl = 'https://www.douyin.com/video/' + id, shortUrl = 'https://v.douyin.com/example/';
  const location = new URL(startUrl);
  const stored = { xhsTranscriptConfigV1:{apiKey:'mock-only'} };
  const listeners = new Set(), window = {
    addEventListener(name, fn) {listeners.add(fn);},
    removeEventListener(name, fn) {listeners.delete(fn);},
    postMessage(data) {queueMicrotask(()=>listeners.forEach(fn=>fn({source:window,origin:location.origin,data})));},
  };
  let contentListener, serviceListener, uploads=0, bills=0;
  const listen = () => ({addListener(){}});
  const chrome = {
    storage:{local:{ async get(k){return {[k]:structuredClone(stored[k])};},
      async set(v){Object.assign(stored,structuredClone(v));}}},
    runtime:{onMessage:listen(),onStartup:listen(),onInstalled:listen()},
    tabs:{async query(){return [{id:17,active:true,url:startUrl}];},async get(){return {title:'完整作品'};},
      async sendMessage(tab,msg){assert.equal(tab,17);return new Promise(resolve=>contentListener(msg,{},resolve));}},
    alarms:{create(){},clear(){},onAlarm:listen()},
  };
  function context(extra) {
    return vm.createContext({URL,console,Headers,Request,Response,Uint8Array,DataView,File,FormData,atob,btoa,
      crypto,AbortSignal,structuredClone,clearTimeout,...extra});
  }
  function run(ctx, file) {vm.runInContext(fs.readFileSync(path.join(base,file),'utf8'),ctx,{filename:file});}
  const page = context({window,location,chrome,performance:{getEntriesByType:()=>[]},
    document:{title:'完整作品',querySelector:()=>null, querySelectorAll:sel=>{
      if (sel.includes('script') && useWorkData) return [{textContent:JSON.stringify(detail)}];
      if (sel==='video' && !useWorkData) return [{currentSrc:audio,duration:1200,paused:false,readyState:4}];
      return [];
    }},
    setTimeout:(fn,ms)=>setTimeout(fn,ms).unref(),
    fetch:async url=>{ assert.equal(url,audio);return new Response(mediaBytes); }});
  chrome.runtime.onMessage={addListener:fn=>{contentListener=fn;}};
  for(const f of ['src/xhs.js','src/sites.js','src/douyin.js','douyin-page.js','content.js']) run(page,f);
  const worker = context({chrome,setTimeout:(fn,ms)=>{if(ms===1200)queueMicrotask(fn);return 1;},
    fetch:async (url,options={})=>{
      if(url===shortUrl)return {ok:true,url:startUrl};
      if(url.includes('/uploads?')) return Response.json({data:{upload_host:'https://example.oss-cn-beijing.aliyuncs.com',
        upload_dir:'dashscope-instant/test', policy:'mock',signature:'mock',oss_access_key_id:'mock',
        x_oss_object_acl:'private',x_oss_forbid_overwrite:'true'}});
      if(url.includes('example.oss-')){
        uploads++; assert.equal(sha(new Uint8Array(await options.body.get('file').arrayBuffer())),sha(mediaBytes));
        return new Response('');
      }
      if(url.endsWith('/transcription')){
        bills++; assert.equal(options.headers['X-DashScope-OssResourceResolve'],'enable');
        assert.match(JSON.parse(options.body).input.file_urls[0],/^oss:\/\/dashscope-instant\/test\//);
        return Response.json({output:{task_id:'simulated-job'}});
      }
      if(url.endsWith('/tasks/simulated-job'))return Response.json({output:{task_status:'SUCCEEDED',results:[{transcription_url:'https://example.org/result'}]}});
      assert.equal(url,'https://example.org/result');
      return Response.json({transcripts:[{sentences:[{begin_time:0,text:'模拟结果'}]}]});
    },
    importScripts:(...files)=>files.forEach(f=>run(worker,f)),
  });
  chrome.runtime.onMessage={addListener:fn=>{serviceListener=fn;}};
  run(worker,'background.js');
  const send = msg=>new Promise(resolve=>serviceListener(msg,{},resolve));
  const first=await send({type:'XHS_START_FROM_URL',url:shortUrl});
  assert.equal(first.ok,true,first.error);
  assert.equal(first.task.taskId,'simulated-job');
  assert.equal(first.task.metadata.durationSeconds,1200);
  await vm.runInContext('pollOnce',worker)('douyin:'+id);
  const cached=await send({type:'XHS_START_FROM_URL',url:startUrl});
  assert.equal(cached.task.status,'completed');
  assert.equal(cached.task.metadata.title,'完整作品');
  assert.equal(uploads,1);assert.equal(bills,1);
}

test('作品独立音轨经下载、上传、提交和恢复后复用同一任务', () => runLinkIntegration(true));
test('只有播放器文件时也先上传，云端无需读取抖音地址', () => runLinkIntegration(false));

test('碎片 MP4 必须含完整连续的音频时间线，不能只凭初始化头中的总时长通过', async () => {
  const hdlr=Buffer.alloc(12); hdlr.write('soun',8);
  const mdhd=Buffer.alloc(24); mdhd.writeUInt32BE(1000,12); mdhd.writeUInt32BE(1200000,16);
  const tkhd=Buffer.alloc(24); tkhd.writeUInt32BE(1,12);
  const mdia=box('mdia',Buffer.concat([box('hdlr',hdlr),box('mdhd',mdhd)]));
  const moov=box('moov',box('trak',Buffer.concat([box('tkhd',tkhd),mdia])));
  function fragment(start) {
    const tfhd=Buffer.alloc(12);tfhd.writeUInt32BE(8);tfhd.writeUInt32BE(1,4);tfhd.writeUInt32BE(1000,8);
    const tfdt=Buffer.alloc(8);tfdt.writeUInt32BE(start,4);
    const trun=Buffer.alloc(8);trun.writeUInt32BE(600,4);
    return Buffer.concat([box('moof',box('traf',Buffer.concat([box('tfhd',tfhd),box('tfdt',tfdt),box('trun',trun)]))),
      box('mdat',Buffer.alloc(600))]);
  }
  const load = parts=>readFile(new Response(Buffer.concat([moov,...parts])),{url:audio,kind:'audio'},1200);
  assert.ok((await load([fragment(0),fragment(600000)])).size > 0);
  await assert.rejects(load([fragment(0)]), /DOUYIN_INCOMPLETE_MEDIA/);
  await assert.rejects(load([fragment(0),fragment(615000)]), /DOUYIN_INCOMPLETE_MEDIA/);
});

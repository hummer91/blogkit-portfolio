'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const crypto=require('node:crypto');
const host=require('../../lib/r2-image-host');
const stamps=require('../../lib/step-stamp');
const {unpublishDiscardedImages,CACHE_NOTE}=require('../../lib/r2-image-unpublish');

const config={accountId:'fake-account',accessKeyId:'fake-key',secretAccessKey:'fake-secret',bucket:'images',publicBase:'https://img.example.test'};
const sha=v=>crypto.createHash('sha256').update(v).digest('hex');
const keyOf=(week,article,n)=>`sample-bakery/${week}/${article}/${sha(`${article}-${n}`)}.png`;

// Local fake S3 speaking the real wire protocol through createR2ImageHost.
async function fake(t,{ignorePrefix=false}={}){
  const objects=new Map(),requests=[];
  const server=http.createServer(async(req,res)=>{
    for await(const _ of req);
    const url=new URL(req.url,'http://local');requests.push({method:req.method,url});
    if(url.searchParams.has('list-type')){
      const prefix=ignorePrefix?'':url.searchParams.get('prefix')||'';
      res.end('<ListBucketResult><IsTruncated>false</IsTruncated>'+[...objects].filter(([k])=>k.startsWith(prefix)).map(([k,b])=>`<Contents><Key>${k}</Key><Size>${b.length}</Size></Contents>`).join('')+'</ListBucketResult>');return;
    }
    const key=decodeURIComponent(url.pathname.slice('/images/'.length));
    if(req.method==='DELETE'){objects.delete(key);res.writeHead(204).end();return;}
    const b=objects.get(key);res.writeHead(b?200:404,b?{'content-length':b.length}:{}).end();
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
  const adapter=host.createR2ImageHost({config,endpoint:`http://127.0.0.1:${server.address().port}`});
  return {objects,requests,adapter,mutations:()=>requests.filter(r=>r.method!=='GET'&&r.method!=='HEAD')};
}

function article(position,extra={}){
  return {keyword:`k${position}`,title:`T${position}`,position,publish_date:'2026-11-07',version:'v01.1',gate:{passed:true,status:'ready',verdict:null,failed_axes:[],remediation:[]},factcheck:{errors:0},eligible:true,eligibility_reason:'passed',files:{draft:null,polish:null,html:'07.publish/blog.html',images:['05.optimize/a.png']},published:null,...extra};
}
// W45: slot 1 discarded (gone), slot 2 used (kept), slot 3 discarded then used (kept).
// gone-extra shares a string prefix with gone but is a different article.
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'blogkit-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const week=path.join(root,'sample-bakery','weekly','2026-W45');
  const write=(slug,a)=>{fs.mkdirSync(path.join(week,slug),{recursive:true});fs.writeFileSync(path.join(week,slug,'article.json'),JSON.stringify(a));};
  write('gone',article(1));write('kept',article(2));write('revived',article(3));write('gone-extra',article(4));
  fs.writeFileSync(path.join(week,'themes.json'),JSON.stringify({customer_decisions:[
    {slot:1,outcome:'used'},{slot:1,outcome:'discarded'},{slot:2,outcome:'used'},{slot:3,outcome:'discarded'},{slot:3,outcome:'used'},{slot:4,outcome:'held'}]}));
  return {root,week,dir:slug=>path.join(week,slug)};
}
function seed(s){
  const keys={};
  for(const a of ['gone','kept','revived','gone-extra']){keys[a]=[1,2,3].map(n=>keyOf('2026-W45',a,n));for(const k of keys[a])s.objects.set(k,Buffer.from('png'));}
  return keys;
}
function snapshotTree(dir){
  const out={};
  const walk=d=>{for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name);if(e.isDirectory())walk(p);else out[path.relative(dir,p)]=sha(fs.readFileSync(p));}};
  walk(dir);return out;
}

test('dry-run lists discarded targets only and changes neither bucket nor files',async t=>{
  const f=fixture(t),s=await fake(t),keys=seed(s);const before=snapshotTree(f.root);
  const r=await unpublishDiscardedImages({root:f.root,slug:'sample-bakery',week:'2026-W45',imageHost:s.adapter});
  assert.equal(r.mode,'dry-run');assert.equal(r.changed,false);
  assert.deepEqual(r.targets.map(x=>x.article),['gone']);
  assert.deepEqual(r.targets[0].keys,[...keys.gone].sort());
  assert.equal(r.targets[0].prefix,'sample-bakery/2026-W45/gone/');
  assert.equal(s.mutations().length,0);assert.equal(s.objects.size,12);
  assert.deepEqual(snapshotTree(f.root),before);
});

test('apply deletes every object under the prefix, confirms HEAD 404 and stamps a record',async t=>{
  const f=fixture(t),s=await fake(t),keys=seed(s);
  const articleBefore=fs.readFileSync(path.join(f.dir('gone'),'article.json'));
  const r=await unpublishDiscardedImages({root:f.root,slug:'sample-bakery',week:'2026-W45',mode:'apply',imageHost:s.adapter,now:()=>new Date('2026-11-07T01:02:03Z')});
  assert.equal(r.changed,true);assert.equal(r.targets[0].deleted,3);assert.equal(r.targets[0].verified,true);
  for(const k of keys.gone){assert.equal(s.objects.has(k),false);assert.ok(s.requests.some(q=>q.method==='HEAD'&&decodeURIComponent(q.url.pathname).endsWith(k)));}
  // HEAD confirmation comes after the deletes.
  const lastDelete=s.requests.map(q=>q.method).lastIndexOf('DELETE'),firstHead=s.requests.map(q=>q.method).indexOf('HEAD');
  assert.ok(firstHead>lastDelete);
  const recordFile=path.join(f.dir('gone'),'image-unpublish.json');
  const record=JSON.parse(fs.readFileSync(recordFile,'utf8'));
  assert.equal(record.prefix,'sample-bakery/2026-W45/gone/');
  assert.equal(record.runs.length,1);
  assert.equal(record.runs[0].at,'2026-11-07T01:02:03.000Z');
  assert.deepEqual(record.runs[0].keys,[...keys.gone].sort());
  assert.ok(record.runs[0].verification.every(v=>v.head_status===404));
  assert.equal(record.runs[0].verified,true);
  assert.equal(record.cache_note,CACHE_NOTE);assert.match(CACHE_NOTE,/최대 4시간/);
  assert.equal(stamps.verify({filePath:recordFile,step:'images-unpublish'}).status,'succeeded');
  assert.deepEqual(fs.readFileSync(path.join(f.dir('gone'),'article.json')),articleBefore);
  assert.ok(!JSON.stringify(record).includes(config.secretAccessKey));
});

test('other articles, including string-prefix neighbours, are never touched even if list ignores prefix',async t=>{
  const f=fixture(t),s=await fake(t,{ignorePrefix:true}),keys=seed(s);
  await unpublishDiscardedImages({root:f.root,slug:'sample-bakery',week:'2026-W45',mode:'apply',imageHost:s.adapter});
  for(const a of ['kept','revived','gone-extra'])for(const k of keys[a])assert.equal(s.objects.has(k),true,k);
  assert.ok(s.requests.filter(q=>q.method==='DELETE').every(q=>decodeURIComponent(q.url.pathname).includes('/sample-bakery/2026-W45/gone/')));
  for(const a of ['kept','revived','gone-extra'])assert.equal(fs.existsSync(path.join(f.dir(a),'image-unpublish.json')),false);
});

test('second apply is idempotent: nothing to delete and record untouched',async t=>{
  const f=fixture(t),s=await fake(t);seed(s);
  await unpublishDiscardedImages({root:f.root,slug:'sample-bakery',week:'2026-W45',mode:'apply',imageHost:s.adapter});
  const recordFile=path.join(f.dir('gone'),'image-unpublish.json');const before=fs.readFileSync(recordFile);
  const deletesBefore=s.requests.filter(q=>q.method==='DELETE').length;
  const r=await unpublishDiscardedImages({root:f.root,slug:'sample-bakery',week:'2026-W45',mode:'apply',imageHost:s.adapter});
  assert.equal(r.changed,false);assert.equal(r.targets[0].deleted,0);assert.equal(r.targets[0].nothing_to_delete,true);
  assert.equal(s.requests.filter(q=>q.method==='DELETE').length,deletesBefore);
  assert.deepEqual(fs.readFileSync(recordFile),before);
});

test('later stray objects append a new run to the existing record',async t=>{
  const f=fixture(t),s=await fake(t);seed(s);
  await unpublishDiscardedImages({root:f.root,slug:'sample-bakery',week:'2026-W45',mode:'apply',imageHost:s.adapter});
  const stray=keyOf('2026-W45','gone',9);s.objects.set(stray,Buffer.from('x'));
  await unpublishDiscardedImages({root:f.root,slug:'sample-bakery',week:'2026-W45',mode:'apply',imageHost:s.adapter});
  const record=JSON.parse(fs.readFileSync(path.join(f.dir('gone'),'image-unpublish.json'),'utf8'));
  assert.equal(record.runs.length,2);assert.deepEqual(record.runs[1].keys,[stray]);
});

test('a published discarded article is refused before any deletion',async t=>{
  const f=fixture(t),s=await fake(t),keys=seed(s);
  fs.writeFileSync(path.join(f.dir('gone'),'article.json'),JSON.stringify(article(1,{published:{at:'2026-11-07'}})));
  for(const mode of ['dry-run','apply'])await assert.rejects(unpublishDiscardedImages({root:f.root,slug:'sample-bakery',week:'2026-W45',mode,imageHost:s.adapter}),/published/);
  assert.equal(s.mutations().length,0);for(const k of keys.gone)assert.equal(s.objects.has(k),true);
});

test('HEAD still finding an object fails, records the unverified result and keeps going safely',async t=>{
  const f=fixture(t),s=await fake(t);seed(s);
  const adapter={...s.adapter,delete:async()=>{}};// delete silently does nothing
  await assert.rejects(unpublishDiscardedImages({root:f.root,slug:'sample-bakery',week:'2026-W45',mode:'apply',imageHost:adapter}),/still present/);
  const record=JSON.parse(fs.readFileSync(path.join(f.dir('gone'),'image-unpublish.json'),'utf8'));
  assert.equal(record.runs[0].verified,false);assert.ok(record.runs[0].verification.every(v=>v.head_status===200));
});

test('decision change while listing aborts before deleting',async t=>{
  const f=fixture(t),s=await fake(t),keys=seed(s);
  const adapter={...s.adapter,list:async a=>{const r=await s.adapter.list(a);fs.writeFileSync(path.join(f.week,'themes.json'),JSON.stringify({customer_decisions:[{slot:1,outcome:'discarded'},{slot:1,outcome:'used'}]}));return r;}};
  await assert.rejects(unpublishDiscardedImages({root:f.root,slug:'sample-bakery',week:'2026-W45',mode:'apply',imageHost:adapter}),/changed/);
  for(const k of keys.gone)assert.equal(s.objects.has(k),true);
});

test('without --week every week is scanned; weeks without themes are skipped',async t=>{
  const f=fixture(t),s=await fake(t);seed(s);
  const w46=path.join(f.root,'sample-bakery','weekly','2026-W46','late');fs.mkdirSync(w46,{recursive:true});
  fs.writeFileSync(path.join(w46,'article.json'),JSON.stringify(article(1)));
  fs.writeFileSync(path.join(path.dirname(w46),'themes.json'),JSON.stringify({customer_decisions:[{position:1,outcome:'discarded'}]}));
  fs.mkdirSync(path.join(f.root,'sample-bakery','weekly','2026-W47','x'),{recursive:true});
  const k=keyOf('2026-W46','late',1);s.objects.set(k,Buffer.from('p'));
  const r=await unpublishDiscardedImages({root:f.root,slug:'sample-bakery',mode:'apply',imageHost:s.adapter});
  assert.deepEqual(r.targets.map(x=>`${x.week}/${x.article}`),['2026-W45/gone','2026-W46/late']);
  assert.equal(s.objects.has(k),false);
});

test('CLI images-unpublish defaults to dry-run, applies with --apply and rejects bad options',async t=>{
  const f=fixture(t),s=await fake(t);seed(s);
  const {main}=require('../../bin/blogkit');const original=process.stdout.write;let output='';process.stdout.write=function(c,...rest){if(String(c).startsWith('{')){output+=c;return true;}return original.call(this,c,...rest);};t.after(()=>{process.stdout.write=original;});
  const args=['images-unpublish','--root',f.root,'--slug','sample-bakery','--week','2026-W45'];
  const dry=await main(args,{imageHost:s.adapter});assert.equal(dry.mode,'dry-run');assert.equal(s.mutations().length,0);
  const applied=await main([...args,'--apply'],{imageHost:s.adapter});assert.equal(applied.mode,'apply');assert.equal(applied.targets[0].deleted,3);
  assert.equal(applied.cache_note,CACHE_NOTE);
  await assert.rejects(main(['images-unpublish','--root',f.root],{imageHost:s.adapter}),/slug/);
  await assert.rejects(main([...args,'--article','gone'],{imageHost:s.adapter}),/option/);
  await assert.rejects(main([...args,'--apply','--apply'],{imageHost:s.adapter}),/Duplicate/);
  assert.match(output,/"mode": "apply"/);assert.ok(!output.includes(config.secretAccessKey));
});

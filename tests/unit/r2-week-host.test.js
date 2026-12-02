'use strict';
// images-host --all hosts every target article of an existing
// week. The fixture week mirrors real brands shapes: HTML-relative '../05.optimize/…'
// src, Korean file names (raw and percent-encoded), several image folders whose
// version differs from the HTML version, '_61_customer.html' and suffixed HTML stems,
// article.json stamps (valid, other-step, stale, absent) and customer decisions.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const crypto=require('node:crypto');
const sharp=require('sharp');
const host=require('../../lib/r2-image-host');
const weekHost=require('../../lib/r2-week-host');
const stamps=require('../../lib/step-stamp');
const {articleContentDigest}=require('../../lib/weekly-content-lifecycle');

const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const config={accountId:'fake-account',accessKeyId:'fake-key',secretAccessKey:'fake-secret',bucket:'images',publicBase:'https://img.example.test'};
const SLUG='sample-bakery',WEEK='2026-W45';

async function fakeS3(t){
 const objects=new Map(),requests=[];let failVerify=()=>false;
 const server=http.createServer(async(req,res)=>{const chunks=[];for await(const c of req)chunks.push(c);const body=Buffer.concat(chunks),url=new URL(req.url,'http://local');requests.push({method:req.method,path:decodeURIComponent(url.pathname)});
  if(url.pathname.startsWith('/public/')){const key=url.pathname.slice(8),b=objects.get(key);if(!b||failVerify(key)){res.writeHead(404).end();return;}res.writeHead(200,{'content-type':'image/png'}).end(b);return;}
  const key=decodeURIComponent(url.pathname.slice('/images/'.length));
  if(req.method==='PUT'){objects.set(key,body);res.writeHead(200).end();return;}
  const b=objects.get(key);res.writeHead(b?200:404,b?{'content-length':b.length}:{}).end();
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const base=`http://127.0.0.1:${server.address().port}`;
 return {objects,requests,setFailVerify(fn){failVerify=fn;},
  adapter:host.createR2ImageHost({config,endpoint:base,fetchImpl:(u,o)=>fetch(String(u).replace(config.publicBase,base+'/public'),o)})};
}

const png=async color=>sharp({create:{width:2,height:2,channels:4,background:color}}).png().toBuffer();
const write=(file,body)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,body);};
const json=v=>JSON.stringify(v,null,2)+'\n';

// Every article: [slug, {html, images:[[relative, color]], src(rel)->html src, stamp, extra}]
async function fixtureWeek(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'blogkit-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const weekDir=path.join(root,SLUG,'weekly',WEEK);
 const specs=[
  {slug:'alpha-guide',position:1,html:'07.publish/alpha-guide_v01.3_61_blog.html',stamp:'article-manifest',
   images:[['05.optimize/alpha-guide_v01.1_41_images/inf_00_표지.png','#112233','raw'],['05.optimize/alpha-guide_v01.1_41_images/09-CTA_상담환영.png','#223344','encoded']]},
  {slug:'beta-checklist',position:2,html:'07.publish/beta-checklist_v01.4_contrast_kicker_61_blog.html',stamp:'BE-73',
   images:[['05.optimize/beta-checklist_v01.3_41_images/00-cover.png','#334455','raw'],['05.optimize/beta-checklist_v01.4_41_images/01-records.png','#445566','raw'],['05.optimize/beta-checklist_v01.3_41_images/09-CTA_consult.png','#556677','raw']]},
  {slug:'gamma-legacy',position:3,html:'07.publish/gamma-legacy_v01.1_61_customer.html',stamp:null,
   images:[['05.optimize/gamma-legacy_v01.1_41_images/01.png','#667788','raw']]},
  {slug:'delta-stale',position:4,html:'07.publish/delta-stale_v01.2_61_blog.html',stamp:'stale',
   images:[['05.optimize/delta-stale_v01.2_41_images/01.png','#778899','raw']]},
  {slug:'epsilon-unmatched',position:5,html:'07.publish/epsilon-unmatched_v01.1_61_blog.html',stamp:'article-manifest',unmatched:true,
   images:[['05.optimize/epsilon-unmatched_v01.1_41_images/01.png','#8899aa','raw']]},
  {slug:'zeta-draft',position:6,html:'07.publish/zeta-draft_v01.1_61_blog.html',stamp:null,eligible:false,
   images:[['05.optimize/zeta-draft_v01.1_41_images/01.png','#99aabb','raw']]},
  {slug:'eta-discarded',position:7,html:'07.publish/eta-discarded_v01.1_61_blog.html',stamp:null,
   images:[['05.optimize/eta-discarded_v01.1_41_images/01.png','#aabbcc','raw']]},
 ];
 const themes={week:WEEK,customer_decisions:[{slot:1,outcome:'used'},{slot:2,outcome:'held'},{slot:7,outcome:'selected'},{slot:7,outcome:'discarded'}]};
 write(path.join(weekDir,'themes.json'),json(themes));
 for(const s of specs){
  const dir=path.join(weekDir,s.slug);
  const images=[];
  for(const [relative,color,form] of s.images){const body=await png(color);write(path.join(dir,relative),body);write(path.join(dir,relative.replace(/\.png$/,'.html')),`<div class="card">${relative}</div>`);images.push({relative,form,body});}
  const src=({relative,form})=>{const rel='../'+relative;return form==='encoded'?rel.split('/').map(p=>encodeURIComponent(p)).join('/'):rel;};
  const html=`<!DOCTYPE html>\n<html lang="ko"><body><h1>${s.slug} 제목</h1>\n`+images.map(i=>`<p>본문 ${i.relative}</p>\n<img src="${src(i)}" alt="그림 &gt; 설명" style="display:block;width:100%">\n`).join('')+(s.unmatched?'<img src="../05.optimize/missing.png">\n':'')+'</body></html>\n';
  write(path.join(dir,s.html),html);stamps.stamp({filePath:path.join(dir,s.html),step:'BE-61'});
  write(path.join(dir,'04.write/draft.md'),`# ${s.slug} draft`);write(path.join(dir,'04.write/polish.md'),`# ${s.slug} polish`);
  write(path.join(dir,'06.review/factcheck.md'),'사실 검토 결과');
  const files={draft:'04.write/draft.md',polish:'04.write/polish.md',html:s.html,images:images.map(i=>i.relative),image_sources:images.map(i=>i.relative.replace(/\.png$/,'.html')),factcheck:'06.review/factcheck.md'};
  const article={keyword:s.slug,title:`${s.slug} 제목`,position:s.position,publish_date:'2026-11-07',version:s.html.match(/_(v\d+\.\d+)_/)[1],
   gate:{passed:s.eligible!==false,status:'ready',verdict:null,failed_axes:[],remediation:[]},factcheck:{errors:0},eligible:s.eligible!==false,eligibility_reason:'passed',
   files,published:null,version_history:[{version:'v01.0',files:{html:'07.publish/old.html',images:[]}}],customer_decisions:[{outcome:'held',at:'2026-11-01T00:00:00Z'}]};
  article.content_digest=articleContentDigest(dir,article);
  const articleFile=path.join(dir,'article.json');write(articleFile,json(article));
  if(s.stamp==='stale'){stamps.stamp({filePath:articleFile,step:'article-manifest'});fs.appendFileSync(articleFile,' ');}
  else if(s.stamp)stamps.stamp({filePath:articleFile,step:s.stamp});
 }
 return {root,weekDir,specs,dir:slug=>path.join(weekDir,slug)};
}

function treeSnapshot(dir){const out=new Map();(function walk(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name);if(e.isDirectory())walk(p);else out.set(path.relative(dir,p),sha(fs.readFileSync(p)));}})(dir);return out;}
const row=(result,slug)=>result.articles.find(r=>r.article===slug);
const run=(f,s,extra={})=>weekHost.hostWeek({root:f.root,slug:SLUG,week:WEEK,imageHost:s.adapter,...extra});

test('dry-run reports a per-article table and changes nothing locally or remotely',async t=>{
 const f=await fixtureWeek(t),s=await fakeS3(t);const before=treeSnapshot(f.root);
 const r=await run(f,s);
 assert.equal(r.mode,'dry-run');
 assert.deepEqual(treeSnapshot(f.root),before);
 assert.ok(s.requests.every(q=>q.method==='HEAD'),'dry-run sends HEAD only');
 assert.deepEqual(r.articles.map(a=>a.article),['alpha-guide','beta-checklist','delta-stale','epsilon-unmatched','eta-discarded','gamma-legacy','zeta-draft']);
 assert.deepEqual({...row(r,'alpha-guide')},{...row(r,'alpha-guide'),status:'would-host',images:2,replaced_src:2,upload:2,skipped_existing:0,proof:'ok',hosted_html:'07.publish/alpha-guide_v01.3_61_blog_r2.html'});
 assert.equal(row(r,'beta-checklist').hosted_html,'07.publish/beta-checklist_v01.4_contrast_kicker_61_blog_r2.html');
 assert.equal(row(r,'gamma-legacy').hosted_html,'07.publish/gamma-legacy_v01.1_61_customer_r2.html');
 assert.equal(row(r,'epsilon-unmatched').status,'failed');assert.equal(row(r,'epsilon-unmatched').proof,'failed');assert.match(row(r,'epsilon-unmatched').error,/src/);
 assert.equal(row(r,'eta-discarded').status,'skipped');assert.equal(row(r,'eta-discarded').reason,'discarded');
 assert.equal(row(r,'zeta-draft').status,'skipped');assert.equal(row(r,'zeta-draft').reason,'not-eligible');
 assert.deepEqual(r.totals,{articles:7,targets:5,images:8,replaced_src:7,upload:7,skipped_existing:0,would_host:4,hosted:0,current:0,skipped:2,failed:1});
 assert.match(weekHost.formatWeekTable(r),/alpha-guide[\s\S]*would-host[\s\S]*epsilon-unmatched[\s\S]*failed/);
});

test('apply hosts every target, keeps sources, digest, decisions; reseals only provable stamps',async t=>{
 const f=await fixtureWeek(t),s=await fakeS3(t);
 const themesBefore=fs.readFileSync(path.join(f.weekDir,'themes.json'));
 const articleBefore=Object.fromEntries(f.specs.map(x=>[x.slug,JSON.parse(fs.readFileSync(path.join(f.dir(x.slug),'article.json')))]));
 const staleStamp=fs.readFileSync(path.join(f.dir('delta-stale'),'article.json.stamp.json'));
 const tree=treeSnapshot(f.root);
 const r=await run(f,s,{mode:'apply'});
 assert.deepEqual(['alpha-guide','beta-checklist','delta-stale','gamma-legacy'].map(a=>row(r,a).status),['hosted','hosted','hosted','hosted']);
 assert.equal(row(r,'epsilon-unmatched').status,'failed');
 assert.equal(r.totals.failed,1);assert.equal(r.totals.hosted,4);
 assert.equal(s.requests.filter(q=>q.method==='PUT').length,7);
 // Only derived hosted files, stamps and article.json may change.
 const after=treeSnapshot(f.root);
 for(const [file,digest] of tree){if(/article\.json(\.stamp\.json)?$/.test(file))continue;assert.equal(after.get(file),digest,`unchanged ${file}`);}
 for(const file of after.keys())if(!tree.has(file))assert.match(file,/_r2\.(html|json)(\.stamp\.json)?$/,`new file ${file}`);
 assert.deepEqual(fs.readFileSync(path.join(f.weekDir,'themes.json')),themesBefore);
 for(const slug of ['alpha-guide','beta-checklist','delta-stale','gamma-legacy']){
  const dir=f.dir(slug),stored=JSON.parse(fs.readFileSync(path.join(dir,'article.json')));const prev=articleBefore[slug];
  const {html_hosted,image_hosting,image_hosting_manifest,...sourceFiles}=stored.files;
  assert.deepEqual({...stored,files:sourceFiles},prev,`${slug} only gains hosting fields`);
  assert.equal(articleContentDigest(dir,stored),prev.content_digest);
  // The approval web app pairs a version's html with that same version's images: hosted html derives from the current entry.
  assert.equal(html_hosted,prev.files.html.replace(/\.html$/,'_r2.html'));
  assert.deepEqual(image_hosting.map(i=>i.path),prev.files.images);
  const hosted=fs.readFileSync(path.join(dir,html_hosted),'utf8'),source=fs.readFileSync(path.join(dir,prev.files.html),'utf8');
  assert.ok(!hosted.includes('../05.optimize'));
  for(const i of image_hosting)assert.equal(s.objects.get(i.key).length,i.bytes);
  require('../../lib/brand-files').validateArticle(stored);
  assert.equal(hosted.length>0&&source.length>0,true);
 }
 assert.equal(stamps.verify({filePath:path.join(f.dir('alpha-guide'),'article.json'),step:'article-manifest'}).status,'succeeded');
 assert.equal(stamps.verify({filePath:path.join(f.dir('beta-checklist'),'article.json'),step:'BE-73'}).status,'succeeded');
 assert.equal(row(r,'alpha-guide').stamp,'resealed');assert.equal(row(r,'beta-checklist').stamp,'resealed');
 assert.equal(fs.existsSync(path.join(f.dir('gamma-legacy'),'article.json.stamp.json')),false);assert.equal(row(r,'gamma-legacy').stamp,'none');
 assert.deepEqual(fs.readFileSync(path.join(f.dir('delta-stale'),'article.json.stamp.json')),staleStamp);assert.equal(row(r,'delta-stale').stamp,'stale-kept');
 // Failed and skipped articles are byte-identical.
 for(const slug of ['epsilon-unmatched','zeta-draft','eta-discarded'])assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.dir(slug),'article.json'))),articleBefore[slug]);
 assert.equal(fs.readdirSync(path.join(f.dir('epsilon-unmatched'),'07.publish')).some(n=>n.includes('_r2')),false);
});

test('one failing article does not block others; rerun processes only what remains',async t=>{
 const f=await fixtureWeek(t),s=await fakeS3(t);
 fs.writeFileSync(path.join(f.dir('epsilon-unmatched'),'07.publish/epsilon-unmatched_v01.1_61_blog.html'),'<img src="../05.optimize/epsilon-unmatched_v01.1_41_images/01.png">');
 stamps.stamp({filePath:path.join(f.dir('epsilon-unmatched'),'07.publish/epsilon-unmatched_v01.1_61_blog.html'),step:'BE-61'});
 s.setFailVerify(key=>key.startsWith(`${SLUG}/${WEEK}/beta-checklist/`));
 const first=await run(f,s,{mode:'apply'});
 assert.equal(row(first,'beta-checklist').status,'failed');assert.match(row(first,'beta-checklist').error,/public verification/);
 assert.equal(fs.readdirSync(path.join(f.dir('beta-checklist'),'07.publish')).some(n=>n.includes('_r2')),false);
 assert.equal(JSON.parse(fs.readFileSync(path.join(f.dir('beta-checklist'),'article.json'))).files.html_hosted,undefined);
 assert.equal(first.totals.hosted,4);
 const hostedMtimes=Object.fromEntries(['alpha-guide','delta-stale','epsilon-unmatched','gamma-legacy'].map(a=>[a,fs.statSync(path.join(f.dir(a),'article.json')).mtimeMs]));
 s.setFailVerify(()=>false);s.requests.length=0;
 const second=await run(f,s,{mode:'apply'});
 assert.equal(row(second,'beta-checklist').status,'hosted');
 for(const a of Object.keys(hostedMtimes)){assert.equal(row(second,a).status,'current');assert.equal(fs.statSync(path.join(f.dir(a),'article.json')).mtimeMs,hostedMtimes[a]);}
 // beta's first object was uploaded before its verification failed; HEAD skips it now.
 assert.equal(s.requests.filter(q=>q.method==='PUT').length,2);
 assert.equal(row(second,'beta-checklist').skipped_existing,1);assert.equal(row(second,'beta-checklist').upload,2);
 assert.deepEqual(second.totals,{...second.totals,hosted:1,current:4,failed:0});
 const tree=treeSnapshot(f.root);s.requests.length=0;
 const third=await run(f,s,{mode:'apply'});
 assert.equal(third.totals.current,5);assert.equal(third.totals.hosted,0);
 assert.deepEqual(treeSnapshot(f.root),tree);
 assert.equal(s.requests.filter(q=>q.method!=='GET').length,0);
 const dry=await run(f,s);
 assert.deepEqual(dry.articles.filter(a=>a.status!=='skipped').map(a=>a.status),Array(5).fill('current'));
 const check=await run(f,s,{mode:'check'});assert.equal(check.totals.failed,0);
});

test('CLI --all prints JSON, writes the table to the log, rejects --article together and reports failures',async t=>{
 const f=await fixtureWeek(t),s=await fakeS3(t);const {main}=require('../../bin/blogkit');
 const original=process.stdout.write;let out='',log='';process.stdout.write=function(c){out+=c;return true;};t.after(()=>{process.stdout.write=original;});
 const args=['images-host','--root',f.root,'--slug',SLUG,'--week',WEEK];
 await assert.rejects(main([...args,'--all','--article','alpha-guide'],{imageHost:s.adapter}),/--all|article/);
 await assert.rejects(main([...args,'--all','--all'],{imageHost:s.adapter}),/Duplicate|--all/);
 const r=await main([...args,'--all'],{imageHost:s.adapter,log:c=>{log+=c;}});
 assert.equal(r.mode,'dry-run');assert.equal(r.totals.failed,1);
 assert.equal(JSON.parse(out).totals.targets,5);
 assert.match(log,/article\s+status/);assert.match(log,/alpha-guide/);
 assert.ok(!out.includes(config.secretAccessKey)&&!log.includes(config.secretAccessKey));
});

test('single --article apply reseals a provable article.json stamp under its own step',async t=>{
 const f=await fixtureWeek(t),s=await fakeS3(t);const {main}=require('../../bin/blogkit');
 const original=process.stdout.write;process.stdout.write=()=>true;t.after(()=>{process.stdout.write=original;});
 const r=await main(['images-host','--root',f.root,'--slug',SLUG,'--week',WEEK,'--article','beta-checklist','--apply'],{imageHost:s.adapter});
 assert.equal(r.changed,true);
 assert.equal(stamps.verify({filePath:path.join(f.dir('beta-checklist'),'article.json'),step:'BE-73'}).status,'succeeded');
});

test('validateArticle accepts Korean card source paths like existing W39 articles',()=>{
 const validate=require('../../lib/brand-files').validateArticle;
 const a={keyword:'k',title:'t',position:1,publish_date:'2026-11-07',version:'v01.6',gate:{passed:true,status:'ready',verdict:null,failed_axes:[],remediation:[]},factcheck:{errors:0},eligible:true,eligibility_reason:'ok',published:null,
  files:{draft:null,polish:null,html:'07.publish/a_v01.6_61_blog.html',images:['05.optimize/a_v01.6_41_images/inf_00_표지.png'],image_sources:['05.optimize/a_v01.6_41_images/inf_00_표지.html']}};
 validate(a);
 assert.throws(()=>validate({...a,files:{...a.files,image_sources:['../escape.html']}}));
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { runWeeklyDrafts, themeSlug } = require('../../lib/weekly-proposal-drafts');
const { preparePublish } = require('../../lib/be-publish-prep');
const { verify } = require('../../lib/step-stamp');
const rootBase = path.resolve(__dirname, '../.tmp');
// Never fall through to the real R2 adapter (this host may have ~/.config/blogkit/r2.env).
const memoryImageHost = () => require('../helpers/memory-image-host').memoryImageHost();
const memoryHostLine = `const memoryImageHost=()=>require(${JSON.stringify(path.resolve(__dirname, '../helpers/memory-image-host.js'))}).memoryImageHost();`;

function fixture(t) {
  fs.mkdirSync(rootBase, { recursive: true });
  const root = fs.mkdtempSync(path.join(rootBase, 'pipeline-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'demo');
  fs.mkdirSync(path.join(dir, 'weekly/2026-W37'), { recursive: true });
  const persona = Object.fromEntries(['brand_name','business_type','customer_persona','customer_detail','differentiator','persona_age_gender','persona_job','persona_job_detail','personality','style','relationship'].map(key => [key, '차분한 브랜드']));
  const brand = { schema_version: 1, id: 1, slug: 'demo', name: 'Demo', industry: null, description: '브랜드 안내', target_audience: '소상공인', tone_keywords: '차분함', risk_allowlist: null, persona, visual: { colors: { primary: {hex:'#223344'}, secondary:{hex:'#eeeeee'}, accent:{hex:'#77aa88'} }, typography:null, imagery:null }, logo:{selected:{path:'logo/demo.svg',kind:'wordmark'}}, cta:{enabled:false,문구:null,연락처:null},related_posts:{enabled:false},exported_at:'2026-09-09T00:00:00.000Z' };
  const goals = { topic_category:'비즈니스',target_keywords:['브랜드'],weekly_target:1,publish_weekdays:['mon'],publish_time:'10:00',benchmark_urls:[],audiences:[{definition:'소상공인',pain:'일관성',is_query_type:true,words_use:['기준'],words_avoid:['대박'],examples:[]}],audience_matrix:null };
  const themes = { week:'2026-W37',goal_snapshot:{weekly_target:1},candidates:[],brief:null,themes:[1,2,3].map(position => ({position,keyword:`브랜드 기준 ${position}`,title:`기준 ${position}`,publish_date:'2026-09-14',search_intent:'정보',content_type:'가이드',rationale:'고객 질문',evidence:{},source:'candidate'})),approval:{status:'approved',by:'editor',at:'2026-09-09T00:00:00.000Z',thread:'approval-1'},selection:{slots:[1],by:'customer',at:'2026-09-09T00:00:00.000Z'},transitions:[] };
  themes.candidate_version='fixture-c1';
  themes.approval.candidate_version=themes.candidate_version;
  themes.approval.candidate_digest=require('../../lib/weekly-content-lifecycle').candidateDigest(themes);
  for (const [name,value] of Object.entries({'brand.json':brand,'goals.json':goals,'weekly/2026-W37/themes.json':themes})) fs.writeFileSync(path.join(dir,name),JSON.stringify(value));
  fs.writeFileSync(path.join(dir,'tone-guide.md'),'# 톤 가이드\n차분하고 구체적으로 설명합니다. 과장하지 않습니다.');
  fs.mkdirSync(path.join(dir,'assets/logo'),{recursive:true});
  fs.writeFileSync(path.join(dir,'assets/logo/demo.svg'),'<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="#223344"/></svg>');
  return {root,dir,themes,options:{root,slug:'demo',week:'2026-W37'}};
}

function adapter(calls, errors=0) {
  return {
    invoke: async (request,meta) => {
      if(typeof request==='string' && meta?.axis) return meta.axis==='brand_tone'?{score:92,highlights:[],recommendations:[]}:{verdict:'pass',needs_review:false,reasons:[],fixes:[]};
      calls.push(request);
      if (request.step === 'BE-32') return { errors, report:`ERROR ${errors}\n원문 대조 완료` };
      if (request.step === 'BE-61') return `<html><body><h1>${request.context.theme.title}</h1><p>브랜드 기준을 설명합니다.</p><img src="${request.context.imagePaths[0]}"></body></html>`;
      if (request.step === 'BE-73') return {passed:true,report:'최종 검수 완료'};
      if (request.step) return `# ${request.step}\n브랜드 기준을 차분하게 설명합니다. [FACT-01]\n출처 https://example.com/reference`;
      throw new Error('Unexpected model call: '+JSON.stringify(request));
    },
    generateImage: async () => require('../helpers/card-image').cardImage(),
    imageHost: memoryImageHost(),
    // A real gate is separately tested in publish-gate.test.js; this seam tests orchestration.
    gate: async () => ({passed:true,status:'ready_for_publish',verdict:{threshold:80,axes:[],evaluated_at:'2026-09-09T00:00:00.000Z',needs_review:false},failed_axes:[],remediation:[]})
  };
}

test('unapproved week and missing tone stop before model calls or article writes',async t=>{
  const f=fixture(t); const calls=[]; const a=adapter(calls);
  f.themes.approval.status='candidates';
  fs.writeFileSync(path.join(f.dir,'weekly/2026-W37/themes.json'),JSON.stringify(f.themes));
  await assert.rejects(runWeeklyDrafts({...f.options,...a}),/approv/i);
  assert.equal(calls.length,0);
  f.themes.approval.status='approved';
  fs.writeFileSync(path.join(f.dir,'weekly/2026-W37/themes.json'),JSON.stringify(f.themes));
  fs.unlinkSync(path.join(f.dir,'tone-guide.md'));
  await assert.rejects(runWeeklyDrafts({...f.options,...a}),/tone/i);
  assert.deepEqual(fs.readdirSync(path.join(f.dir,'weekly/2026-W37')),['themes.json']);
});

test('approved files run BE stages in order, stamp outputs and prepare only selected article',async t=>{
  const f=fixture(t);const calls=[];const original=fs.readFileSync(path.join(f.dir,'weekly/2026-W37/themes.json'),'utf8');
  const result=await runWeeklyDrafts({...f.options,...adapter(calls)});
  assert.equal(result.articles.length,3);
  const expected=['BE-11','BE-21','BE-31','BE-33','BE-32','BE-41','BE-51','BE-52','BE-65','BE-61','BE-71','BE-72','BE-73'];
  assert.deepEqual(calls.slice(0,13).map(x=>x.step),expected);
  const article=result.articles[0];
  assert.equal(article.eligible,true);
  const workspace=path.join(f.dir,'weekly/2026-W37',themeSlug(f.themes.themes[0]));
  assert.equal(fs.existsSync(path.join(workspace,'article.json')),true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(workspace,'brand-config.json'),'utf8')).cta.enabled,false);
  assert.match(fs.readFileSync(path.join(workspace,'audience-vocabulary.md'),'utf8'),/기준/);
  assert.ok(calls[0].context.audience_vocab_path);
  assert.match(fs.readFileSync(path.join(workspace,'.gitignore'),'utf8'),/^01\.collect\/$/m);
  for(const filename of [article.files.draft,article.files.polish,article.files.html,...article.files.images]){
    assert.match(filename,/^[\x20-\x7e]+$/);assert.equal(path.isAbsolute(filename),false);
    assert.equal(verify({filePath:path.join(workspace,filename)}).status,'succeeded');
  }
  assert.equal(fs.readFileSync(path.join(f.dir,'weekly/2026-W37/themes.json'),'utf8'),original);
  f.themes.customer_decisions=[{slot:1,outcome:'used',by:'customer',at:'2026-09-14T01:00:00Z',thread:'fixture:completed-choice',article_version:article.version,article_digest:article.content_digest}];
  fs.writeFileSync(path.join(f.dir,'weekly/2026-W37/themes.json'),JSON.stringify(f.themes));
  assert.equal(preparePublish(f.options).articles.length,1);
  fs.appendFileSync(path.join(workspace,article.files.html),'changed');
  assert.throws(()=>preparePublish(f.options),/integrity|stamp/i);
});

test('fact errors or failed gate remain ineligible even when final QA passes',async t=>{
  const f=fixture(t);
  const result=await runWeeklyDrafts({...f.options,...adapter([],1)});
  assert.equal(result.articles[0].eligible,false);
  assert.throws(()=>preparePublish(f.options),/eligible|fact/i);
  const second=await runWeeklyDrafts({...f.options,...adapter([]),gate:async()=>({passed:false,status:'blocked',verdict:{threshold:80,axes:[],needs_review:true},failed_axes:['brand_tone'],remediation:[]})});
  assert.equal(second.articles[0].eligible,false);
  assert.notEqual(second.articles[0].version,result.articles[0].version);
});

test('malformed factcheck and missing adapters fail closed',async t=>{
  const f=fixture(t);const a=adapter([]);
  await assert.rejects(runWeeklyDrafts(f.options),/invoke|adapter/i);
  await assert.rejects(runWeeklyDrafts({...f.options,...a,invoke:async r=>r.step==='BE-32'?{report:'looks fine'}:a.invoke(r)}),/fact|BE-32/i);
});

test('CLI dispatches draft and prepare and rejects unknown commands',t=>{
  const f=fixture(t);
  const cli=path.resolve(__dirname,'../../bin/blogkit.js');
  const bad=spawnSync(process.execPath,[cli,'typo'],{encoding:'utf8'});
  assert.notEqual(bad.status,0);assert.match(bad.stderr,/command|usage/i);
  const prep=spawnSync(process.execPath,[cli,'prepare','--root',f.root,'--slug','demo','--week','2026-W37'],{encoding:'utf8'});
  assert.notEqual(prep.status,0);assert.match(prep.stderr,/article|missing|ENOENT/i);
  const adapterPath=path.join(f.root,'adapter.cjs');
  fs.writeFileSync(adapterPath,`${memoryHostLine} module.exports = (${adapter.toString()})([]); module.exports.generateImage=()=>require(${JSON.stringify(path.resolve(__dirname,'../helpers/card-image.js'))}).cardImage();`);
  const draft=spawnSync(process.execPath,[cli,'draft','--root',f.root,'--slug','demo','--week','2026-W37','--adapter',adapterPath],{encoding:'utf8'});
  assert.equal(draft.status,0,draft.stderr);
  const result=JSON.parse(draft.stdout);
  assert.equal(result.articles.length,3);
  assert.equal(result.articles[0].eligible,true);
  assert.ok(result.articles[0].gate.verdict.axes.some(axis=>axis.axis==='brand_tone'));
  f.themes.customer_decisions=[{slot:1,outcome:'used',by:'customer',at:'2026-09-14T01:00:00Z',thread:'fixture:completed-choice',article_version:result.articles[0].version,article_digest:result.articles[0].content_digest}];
  fs.writeFileSync(path.join(f.dir,'weekly/2026-W37/themes.json'),JSON.stringify(f.themes));
  const ready=spawnSync(process.execPath,[cli,'prepare','--root',f.root,'--slug','demo','--week','2026-W37'],{encoding:'utf8'});
  assert.equal(ready.status,0,ready.stderr);
  assert.equal(JSON.parse(ready.stdout).articles.length,1);
  const assets=spawnSync(process.execPath,[cli,'assets','--root',f.root,'--slug','demo'],{encoding:'utf8'});
  assert.equal(assets.status,0,assets.stderr);
  assert.equal(JSON.parse(assets.stdout).length,7);
  assert.equal(fs.readdirSync(path.join(f.dir,'assets/blog')).filter(file=>file.endsWith('.png')).length,7);
});

test('CLI scout -> human approval -> draft -> prepare uses only brand files',t=>{
  const f=fixture(t);
  const cli=path.resolve(__dirname,'../../bin/blogkit.js');
  const adapterPath=path.join(f.root,'scout-adapter.cjs');
  fs.writeFileSync(adapterPath,`
    ${memoryHostLine}
    const base=(${adapter.toString()})([]);
    base.generateImage=()=>require(${JSON.stringify(path.resolve(__dirname,'../helpers/card-image.js'))}).cardImage();
    let calls=0;
    module.exports={...base,
      recon:async()=>({available:false,results:[]}),
      invoke:async(request,meta)=>{
        if(typeof request!=='string'||meta?.axis) return base.invoke(request,meta);
        calls++;
        if(calls===1) return JSON.stringify([{keyword:'파일 기반 블로그',search_intent:'정보형'}]);
        if(calls===2) return JSON.stringify([{title:'파일 기반 글감',description:'설명',keywords:['파일 기반 블로그'],rationale:'파일 근거'}]);
        return JSON.stringify({narrative:'정찰 결과를 확인했고 승인 후보를 정리했습니다. 운영진 승인을 기다립니다.'});
      }
    };
  `);
  const args=['--root',f.root,'--slug','demo','--week','2026-W38'];
  const run=command=>spawnSync(process.execPath,[cli,command,...args,...(command==='prepare'?[]:['--adapter',adapterPath])],{encoding:'utf8'});
  const scout=run('scout');assert.equal(scout.status,0,scout.stderr);
  const themesPath=path.join(f.dir,'weekly/2026-W38/themes.json');
  const proposal=JSON.parse(fs.readFileSync(themesPath,'utf8'));
  assert.equal(proposal.approval.status,'candidates');
  assert.ok(proposal.themes.length);
  assert.notEqual(run('draft').status,0,'engine may not approve its own candidates');
  assert.deepEqual(fs.readdirSync(path.dirname(themesPath)),['themes.json']);
  // Simulate the external human approval/selection boundary; no engine method grants approval.
  proposal.themes=[1,2,3].map((position)=>({...proposal.themes[0],position,keyword:position===1?'파일 기반 블로그':`파일 기반 블로그 ${position}`}));
  proposal.candidate_version='fixture-c2';
  proposal.approval={status:'approved',by:'editor',at:'2026-09-09T00:00:00.000Z',thread:'approval-2'};
  proposal.approval.candidate_version=proposal.candidate_version;
  proposal.approval.candidate_digest=require('../../lib/weekly-content-lifecycle').candidateDigest(proposal);
  proposal.selection={slots:[1],by:'customer',at:'2026-09-09T00:00:00.000Z'};
  fs.writeFileSync(themesPath,JSON.stringify(proposal));
  const draft=run('draft');assert.equal(draft.status,0,draft.stderr);
  const completed=JSON.parse(draft.stdout).articles[0];
  proposal.customer_decisions=[{slot:1,outcome:'used',by:'customer',at:'2026-09-14T01:00:00Z',thread:'fixture:completed-choice',article_version:completed.version,article_digest:completed.content_digest}];
  fs.writeFileSync(themesPath,JSON.stringify(proposal));
  const ready=run('prepare');assert.equal(ready.status,0,ready.stderr);
  const article=JSON.parse(ready.stdout).articles[0];
  assert.equal(article.keyword,'파일 기반 블로그');
  assert.equal(article.eligible,true);
  assert.equal(fs.existsSync(path.join(article.workspace,'article.json')),true);
});

test('PNG-only adapter and square PNG with a short card cannot pass BE-71',async t=>{
  const f=fixture(t),a=adapter([]),image=await require('../helpers/card-image').cardImage();
  await assert.rejects(runWeeklyDrafts({...f.options,...a,generateImage:async()=>image.buffer}),/PNG-only|card HTML/);
  const short={...image,html:image.html.replace('.card{display:flex;', '.card{height:261px;display:flex;')};
  await assert.rejects(runWeeklyDrafts({...f.options,...a,generateImage:async()=>short}),/BE-71 card geometry BLOCK/);
  const workspace=path.join(f.dir,'weekly/2026-W37',themeSlug(f.themes.themes[0]));
  assert.equal(fs.existsSync(path.join(workspace,'article.json')),false);
  const json=fs.readdirSync(path.join(workspace,'06.review')).find(name=>name.endsWith('_71_card_geometry.json'));
  const audit=JSON.parse(fs.readFileSync(path.join(workspace,'06.review',json),'utf8'));
  assert.equal(audit.cards[0].report.passed,false);
  assert.ok(audit.cards[0].report.errors.length);
  const markdown=fs.readdirSync(path.join(workspace,'06.review')).find(name=>name.endsWith('_71_image_audit.md'));
  assert.match(fs.readFileSync(path.join(workspace,'06.review',markdown),'utf8'),/BLOCK/);
});

test('geometry HTML and audit are stamped, digest-bound, and required by prepare',async t=>{
  const f=fixture(t),result=await runWeeklyDrafts({...f.options,...adapter([])}),article=result.articles[0];
  const workspace=path.join(f.dir,'weekly/2026-W37',themeSlug(f.themes.themes[0]));
  const audit=JSON.parse(fs.readFileSync(path.join(workspace,article.files.image_audit),'utf8'));
  assert.equal(audit.cards[0].report.passed,true);
  for(const file of [...article.files.image_sources,article.files.image_audit]) assert.equal(verify({filePath:path.join(workspace,file)}).status,'succeeded');
  const {verifyCardAudit}=require('../../lib/card-audit-evidence');
  const check=()=>verifyCardAudit({article,resolveFile:file=>path.join(workspace,file)});
  check();
  const source=path.join(workspace,article.files.image_sources[0]),original=fs.readFileSync(source);
  fs.appendFileSync(source,'<!-- changed source -->');
  assert.notEqual(require('../../lib/weekly-content-lifecycle').articleContentDigest(workspace,article),article.content_digest);
  assert.throws(check,/integrity|stamp/);
  require('../../lib/step-stamp').stamp({filePath:source,step:'BE-41'});
  assert.throws(check,/digest/,'restamping HTML cannot refresh an old geometry audit');
  fs.writeFileSync(source,original);require('../../lib/step-stamp').stamp({filePath:source,step:'BE-41'});
  check();
  const auditFile=path.join(workspace,article.files.image_audit);
  delete audit.cards[0].report.measurements.linkage;
  fs.writeFileSync(auditFile,JSON.stringify(audit));
  require('../../lib/step-stamp').stamp({filePath:auditFile,step:'BE-71'});
  assert.throws(check,/BLOCK/,'incomplete audit cannot pass even if restamped');
  const legacy={...article,files:{...article.files}};delete legacy.files.image_sources;delete legacy.files.image_audit;
  assert.throws(()=>verifyCardAudit({article:legacy,resolveFile:file=>path.join(workspace,file)}),/evidence missing/);
});

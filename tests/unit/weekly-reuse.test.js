'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const lifecycle=require('../../lib/weekly-content-lifecycle');
const files=require('../../lib/brand-files'),stamps=require('../../lib/step-stamp');
const {runWeeklyDrafts}=require('../../lib/weekly-proposal-drafts');
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
function setup(t,reuseCount=2){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'blogkit-reuse-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.cpSync(path.join(__dirname,'../fixtures/sample-bakery'),path.join(root,'sample-bakery'),{recursive:true});
 const brand=files.loadBrand(root,'sample-bakery');brand.logo.selected={path:'logo/test.svg',kind:'wordmark'};
 fs.mkdirSync(path.join(root,'sample-bakery/assets/logo'),{recursive:true});fs.writeFileSync(path.join(root,'sample-bakery/assets/logo/test.svg'),'<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>');fs.writeFileSync(path.join(root,'sample-bakery/brand.json'),JSON.stringify(brand));
 const target=reuseCount===3?1:2;
 const themes={week:'2026-W39',goal_snapshot:{weekly_target:target},candidates:[],brief:null,themes:[],approval:{status:'approved',by:'ops',at:'2026-09-14T00:00:00Z',thread:'fixture:approval'},selection:{slots:[]},transitions:[],candidate_version:'c1'};
 for(let i=1;i<=target*3;i++){
  const theme={position:i,slug:`topic-${i}`,keyword:`질문 ${i}`,title:`제목 ${i}`,publish_date:'2026-09-21',search_intent:'정보',content_type:'guide',rationale:'fixture',evidence:{},source:'candidate'};
  if(i<=reuseCount){
   const sourceSlug=`held-${i}`,dir=files.articleDir(root,'sample-bakery','2026-W38',sourceSlug);fs.mkdirSync(dir,{recursive:true});
   const article={keyword:theme.keyword,title:theme.title,position:i,publish_date:'2026-09-14',version:'v01.1',status:'held',gate:{passed:true,status:'ready',verdict:null,failed_axes:[],remediation:[]},factcheck:{errors:0},eligible:true,eligibility_reason:'fixture',files:{draft:'draft.md',polish:'polish.md',html:'article.html',images:['image.png']},published:null,first_topic:null,first_topic_status:'not-recorded',version_history:[{version:'v01.1',kind:'initial',at:'2026-09-01T00:00:00Z'}],customer_decisions:[{slot:i,outcome:'held',article_version:'v01.1',by:'customer',at:'2026-09-02T00:00:00Z',thread:'fixture:decision'}]};
   for(const [name,step,body] of [['draft.md','BE-31','원래 초안'],['polish.md','BE-33','원래 본문'],['article.html','BE-61','<html><body>원래 본문<img src="image.png"></body></html>'],['image.png','BE-41',PNG]]){fs.writeFileSync(path.join(dir,name),body);stamps.stamp({filePath:path.join(dir,name),step});}
   article.content_digest=lifecycle.articleContentDigest(dir,article);files.writeArticle(root,'sample-bakery','2026-W38',sourceSlug,article);
   theme.source='held_reuse';theme.reuse={source_brand:'sample-bakery',source_week:'2026-W38',source_slug:sourceSlug,source_version:article.version,source_digest:article.content_digest};
   theme.reuse_review={by:'reviewer',at:'2026-09-14T00:00:00Z',source_version:article.version,source_digest:article.content_digest,content_digest:article.content_digest,checks:{facts:true,date:true,direction:true,images:true,integrity:true}};
  }
  themes.themes.push(theme);
 }
 themes.approval.candidate_version=themes.candidate_version;themes.approval.candidate_digest=lifecycle.candidateDigest(themes);files.writeThemes(root,'sample-bakery',themes.week,themes);
 return {root,themes,options:{root,slug:'sample-bakery',week:themes.week}};
}
const adapters=calls=>({invoke:async r=>{calls.push(r);if(r.step==='BE-32')return {errors:0,report:'확인'};if(r.step==='BE-73')return {passed:true,report:'완료'};if(r.step==='BE-61')return `<html><body>본문<img src="${r.context.imagePaths[0]}"></body></html>`;return '검증된 본문';},generateImage:async()=>require('../helpers/card-image').cardImage(),imageHost:require('../helpers/memory-image-host').memoryImageHost(),gate:async()=>({passed:true,status:'ready',verdict:{},failed_axes:[],remediation:[]})});
test('N2 with two verified held articles makes four new complete candidates, selection stays empty',async t=>{
 const f=setup(t),calls=[];const before=fs.readFileSync(path.join(f.root,'sample-bakery/weekly/2026-W38/held-1/article.json'));
 const result=await runWeeklyDrafts({...f.options,...adapters(calls)});
 assert.equal(result.articles.length,6);assert.equal(calls.filter(c=>c.step==='BE-11').length,4);assert.equal(result.articles.filter(a=>a.reuse).length,2);
 const reused=result.articles[0];assert.equal(reused.first_topic,null);assert.equal(reused.customer_decisions[0].outcome,'held');assert.equal(reused.version,'v01.1');assert.equal(reused.version_history.at(-1).kind,'carried_forward');
 assert.deepEqual(fs.readFileSync(path.join(f.root,'sample-bakery/weekly/2026-W38/held-1/article.json')),before);
 assert.deepEqual(fs.readFileSync(path.join(f.root,'sample-bakery/weekly/2026-W39/topic-1/image.png')),PNG);
 assert.deepEqual(files.loadThemes(f.root,'sample-bakery',f.themes.week).selection.slots,[]);
});
test('reuse-only bundle does not need or invoke generation adapters and retries preserve the same version',async t=>{
 const f=setup(t,3);const first=await runWeeklyDrafts(f.options);const again=await runWeeklyDrafts(f.options);
 assert.equal(first.articles.length,3);assert.equal(again.articles[0].version,'v01.1');assert.equal(again.articles[0].version_history.length,2);
});
test('same candidate version with changed body is blocked before any generation or copy',async t=>{
 const f=setup(t),calls=[];f.themes.themes[0].title='바뀐 제목';files.writeThemes(f.root,'sample-bakery',f.themes.week,f.themes);
 await assert.rejects(runWeeklyDrafts({...f.options,...adapters(calls)}),/stale|digest/);assert.equal(calls.length,0);assert.equal(fs.existsSync(path.join(f.root,'sample-bakery/weekly/2026-W39/topic-1')),false);
});
test('versioned publish preparation needs a current customer used decision after completion',async t=>{
 const f=setup(t,3),result=await runWeeklyDrafts(f.options),{preparePublish}=require('../../lib/be-publish-prep');
 f.themes.selection.slots=[1];files.writeThemes(f.root,'sample-bakery',f.themes.week,f.themes);
 assert.throws(()=>preparePublish(f.options),/decision|선택|customer/);
 f.themes.customer_decisions=[{slot:1,outcome:'used',by:'customer',at:'2026-09-14T01:00:00Z',thread:'fixture:choice',article_version:result.articles[0].version,article_digest:result.articles[0].content_digest}];
 files.writeThemes(f.root,'sample-bakery',f.themes.week,f.themes);assert.throws(()=>preparePublish(f.options),/geometry evidence missing/,'legacy PNG-only held versions need a new audited release before publishing');
 f.themes.customer_decisions[0].article_digest='old';files.writeThemes(f.root,'sample-bakery',f.themes.week,f.themes);
 assert.throws(()=>preparePublish(f.options),/decision|digest/);
});
test('tampered source, discarded article, cross-brand reference and incomplete review fail closed',async t=>{
 for(const variant of ['tampered','discarded','cross-brand','review'])await t.test(variant,async t=>{
  const f=setup(t),dir=path.join(f.root,'sample-bakery/weekly/2026-W38/held-1');
  if(variant==='tampered')fs.appendFileSync(path.join(dir,'polish.md'),'changed');
  if(variant==='discarded'){const a=files.loadArticle(f.root,'sample-bakery','2026-W38','held-1');a.status='discarded';files.writeArticle(f.root,'sample-bakery','2026-W38','held-1',a);}
  if(variant==='cross-brand')f.themes.themes[0].reuse.source_brand='other';
  if(variant==='review')f.themes.themes[0].reuse_review.checks.facts=false;
  f.themes.approval.candidate_digest=lifecycle.candidateDigest(f.themes);files.writeThemes(f.root,'sample-bakery',f.themes.week,f.themes);
  const calls=[];await assert.rejects(runWeeklyDrafts({...f.options,...adapters(calls)}),/reuse|held|digest|integrity|brand|review/i);assert.equal(calls.length,0);
 });
});

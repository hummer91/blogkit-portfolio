'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {writeAudienceVocabularyFile}=require('../../lib/audience-vocabulary');
test('completion exposes only pure persisted status vocabulary',()=>{
 const c=require('../../lib/skill-completion');
 assert.deepEqual(Object.keys(c).sort(),['JOB_STATUSES','normalizeJobStatus']);
 assert.equal(c.normalizeJobStatus(' Succeeded '),'succeeded');
 assert.equal(c.normalizeJobStatus('toString'),null);
});
test('persona helper reads explicit tone guide and blocks banned vocabulary',t=>{
 const dir=fs.mkdtempSync(path.join(__dirname,'persona-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const guide=path.join(dir,'tone-guide.md'),article=path.join(dir,'article.md');
 fs.writeFileSync(guide,'## 기피 어휘\n- 대박\n');fs.writeFileSync(article,'차분한 설명');
 const run=()=>spawnSync(process.execPath,['skills/BE-73/check_persona_drift.js',guide,article],{cwd:path.resolve(__dirname,'../..'),encoding:'utf8'});
 let r=run();assert.equal(r.status,0,r.stderr+r.stdout);
 fs.writeFileSync(article,'대박');r=run();assert.equal(r.status,1);assert.match(r.stdout,/대박/);
 fs.unlinkSync(guide);assert.equal(run().status,1);
});
test('audience vocabulary reads goals and removes stale derived words',t=>{
 const root=fs.mkdtempSync(path.join(__dirname,'vocab-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const brand=path.join(root,'demo');fs.mkdirSync(brand);const goals=path.join(brand,'goals.json');
 fs.writeFileSync(goals,JSON.stringify({audiences:[{definition:'독자',words_use:['차분'],words_avoid:['대박']}]}));
 const options={root,slug:'demo',workspaceDir:path.join(brand,'weekly','2026-W37','topic')};
 const result=writeAudienceVocabularyFile(options);assert.equal(result.written,true);assert.match(fs.readFileSync(result.path,'utf8'),/쓰지 말 말: 대박/);
 fs.writeFileSync(goals,'{"audiences":[]}');assert.equal(writeAudienceVocabularyFile(options).written,false);assert.equal(fs.existsSync(result.path),false);
});

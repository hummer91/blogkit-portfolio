'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {checkReachability}=require('../../lib/maintenance/reachability');

test('CLI closure includes lazy imports and detects missing transitive dependencies',t=>{
  const base=path.join(__dirname,'../.tmp');fs.mkdirSync(base,{recursive:true});
  const root=fs.mkdtempSync(path.join(base,'reach-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'bin'));fs.mkdirSync(path.join(root,'lib'));
  fs.writeFileSync(path.join(root,'bin/blogkit.js'),"function later(){return require('../lib/runner');}");
  fs.writeFileSync(path.join(root,'lib/runner.js'),"require('./missing');");
  const bad=checkReachability(root);
  assert.equal(bad.ok,false);assert.match(bad.errors.join(' '),/missing/);
  fs.writeFileSync(path.join(root,'lib/missing.js'),"module.exports={};");
  const good=checkReachability(root);
  assert.equal(good.ok,true);assert.equal(good.files.length,3);
});

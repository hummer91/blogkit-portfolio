'use strict';
const fs=require('node:fs');
const path=require('node:path');

// Inspect literal CommonJS dependencies, including lazy imports, without invoking
// models, browsers or filesystem-producing engine functions.
function checkReachability(root=path.resolve(__dirname,'../..')) {
  const seen=new Set();const errors=[];
  function visit(file) {
    if(seen.has(file)) return;
    seen.add(file);
    let source;
    try {source=fs.readFileSync(file,'utf8');} catch(error) {errors.push(`${path.relative(root,file)}: ${error.code}`);return;}
    if(path.extname(file)==='.json') return;
    for(const match of source.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const name=match[1];
      if(!name.startsWith('.')) continue;
      const base=path.resolve(path.dirname(file),name);
      const target=[base,`${base}.js`,`${base}.json`,path.join(base,'index.js')].find(candidate=>{
        try{return fs.statSync(candidate).isFile();}catch{return false;}
      });
      if(!target) errors.push(`${path.relative(root,file)} -> ${name}: missing dependency`);
      else visit(target);
    }
  }
  visit(path.join(root,'bin/blogkit.js'));
  return {ok:errors.length===0,files:[...seen].map(file=>path.relative(root,file)).sort(),errors};
}

if(require.main===module) {
  const result=checkReachability();
  process.stdout.write(JSON.stringify(result,null,2)+'\n');
  if(!result.ok) process.exitCode=1;
}
module.exports={checkReachability};

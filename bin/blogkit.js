#!/usr/bin/env node
'use strict';
const path=require('node:path');

async function main(argv=process.argv.slice(2), effects={}) {
  const [command,...args]=argv;
  if(command==='images-host') {
    const result=await imagesHost(args,effects);
    process.stdout.write(JSON.stringify(result,null,2)+'\n');
    return result;
  }
  if(command==='images-unpublish') {
    const result=await imagesUnpublish(args,effects);
    process.stdout.write(JSON.stringify(result,null,2)+'\n');
    return result;
  }
  if(!['draft','prepare','scout','assets'].includes(command)) throw new Error('Usage: blogkit draft|prepare|scout|assets --root PATH --slug SLUG [--week YYYY-Www] [--adapter PATH]');
  const options={};
  for(let i=0;i<args.length;i+=2) {
    if(!['--root','--slug','--week','--adapter'].includes(args[i])||!args[i+1]||args[i+1].startsWith('--')) throw new Error('Invalid command option');
    const key=args[i].slice(2);if(options[key]) throw new Error('Duplicate command option');options[key]=args[i+1];
  }
  if(!options.root||!options.slug||(command!=='assets'&&!options.week)) throw new Error('root, slug and week are required');
  options.root=path.resolve(options.root);
  if(options.adapter) {
    const adapter=require(path.resolve(options.adapter));
    // Adapters provide effects, never identity or approval overrides.
    for(const key of ['invoke','generateImage','guardrailInvoke','recon','crawl','fetch','sleep','volumeProvider']) if(typeof adapter[key]==='function') options[key]=adapter[key];
    // Test/alternate image host effects only; without it draft uses the real R2 adapter.
    if(adapter.imageHost&&typeof adapter.imageHost==='object') options.imageHost=adapter.imageHost;
    delete options.adapter;
  }
  let result;
  if(command==='draft') result=await require('../lib/weekly-proposal-drafts').runWeeklyDrafts(options);
  if(command==='prepare') result=require('../lib/be-publish-prep').preparePublish(options);
  if(command==='scout') result=await require('../lib/weekly-topic-scout').runWeeklyTopicScout(options);
  if(command==='assets') result=await require('../lib/blog-assets').generateBlogAssets({...options,brand:require('../lib/brand-files').loadBrand(options.root,options.slug)});
  process.stdout.write(JSON.stringify(result,null,2)+'\n');
  return result;
}

async function imagesHost(args,{imageHost,log=chunk=>process.stderr.write(chunk)}={}) {
  const options={};let mode='dry-run';let explicitMode=false;
  for(let i=0;i<args.length;i++) {
    const arg=args[i];
    if(arg==='--all') { if(options.all) throw new Error('Duplicate images-host option');options.all=true;continue; }
    if(['--apply','--check'].includes(arg)) {
      if(explicitMode) throw new Error('images-host modes are mutually exclusive');
      explicitMode=true;mode=arg==='--apply'?'apply':'check';continue;
    }
    if(!['--root','--slug','--week','--article'].includes(arg)||!args[i+1]||args[i+1].startsWith('--')) throw new Error('Invalid images-host option');
    const key=arg.slice(2);
    if(options[key]) throw new Error('Duplicate images-host option');
    options[key]=args[++i];
  }
  if(!options.root||!options.slug||!options.week||!options.article===!options.all) throw new Error('images-host requires root, slug, week and exactly one of --article or --all');
  const weekHost=require('../lib/r2-week-host');
  if(options.all) {
    const result=await weekHost.hostWeek({root:options.root,slug:options.slug,week:options.week,mode,imageHost});
    log(weekHost.formatWeekTable(result));
    return result;
  }
  // Persists hosting fields and reseals a provable article.json stamp.
  const result=await weekHost.hostArticleFile({...options,mode,imageHost});
  // Keep command output small; source article metadata belongs to its file.
  return {mode,changed:result.changed,...(result.skipped?{skipped:result.skipped}:{}),counts:result.counts,
    ...(result.article.files.html_hosted?{html_hosted:result.article.files.html_hosted,image_hosting_manifest:result.article.files.image_hosting_manifest}:{})};
}
// discarded-article image removal. Default dry-run; --apply deletes.
async function imagesUnpublish(args,{imageHost}={}) {
  const options={};let mode='dry-run';
  for(let i=0;i<args.length;i++) {
    const arg=args[i];
    if(arg==='--apply') { if(mode==='apply') throw new Error('Duplicate images-unpublish option'); mode='apply'; continue; }
    if(!['--root','--slug','--week'].includes(arg)||!args[i+1]||args[i+1].startsWith('--')) throw new Error('Invalid images-unpublish option');
    const key=arg.slice(2);
    if(options[key]) throw new Error('Duplicate images-unpublish option');
    options[key]=args[++i];
  }
  if(!options.root||!options.slug) throw new Error('images-unpublish requires root and slug');
  return require('../lib/r2-image-unpublish').unpublishDiscardedImages({...options,mode,imageHost});
}
if(require.main===module) main().then(result=>{if(result?.totals?.failed)process.exitCode=1;}).catch(error=>{process.stderr.write(error.message+'\n');process.exitCode=1;});
module.exports={main};

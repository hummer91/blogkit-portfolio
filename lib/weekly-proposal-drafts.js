'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const files = require('./brand-files');
const stamps = require('./step-stamp');
const lifecycle = require('./weekly-content-lifecycle');
const { auditCard, formatAuditMarkdown } = require('./card-geometry');
const { createR2ImageHost, hostArticleImages } = require('./r2-image-host');

const DIRECTORIES = ['01.collect','02.analyze','04.write','05.optimize','06.review','07.publish'];
const STEPS = [
  ['BE-11','01.collect','11_sources'], ['BE-21','02.analyze','21_facts'],
  ['BE-31','04.write','31_draft'], ['BE-33','04.write','33_polish'],
  ['BE-32','06.review','32_factcheck'], ['BE-41','05.optimize','41_image_map'],
  ['BE-51','05.optimize','51_mobile'], ['BE-52','05.optimize','52_hashtags'],
  ['BE-65','05.optimize','65_blocks'], ['BE-61','07.publish','61_blog'],
  ['BE-71','06.review','71_image_audit'], ['BE-72','06.review','72_fact_audit'],
  ['BE-73','06.review','73_final_qa'],
];

function themeSlug(theme) {
  if (theme.slug != null) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(theme.slug)) throw new Error('Invalid theme slug');
    return theme.slug;
  }
  const ascii = theme.keyword.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,48).replace(/-$/,'');
  return `${ascii || 'topic'}-${crypto.createHash('sha256').update(theme.keyword).digest('hex').slice(0,10)}`;
}

function loadApproved({root,slug,week}) {
  const brand = files.loadBrand(root,slug);
  const goals = files.loadGoals(root,slug);
  const toneGuide = files.loadToneGuide(root,slug);
  const themes = files.loadThemes(root,slug,week);
  const approval = themes.production_approval || themes.productionApproval || themes.approval;
  if (approval.status !== 'approved' || !themes.themes.length) throw new Error('Week needs approved themes');
  if (typeof toneGuide === 'string' ? !toneGuide.trim() : !toneGuide || toneGuide.found === false) throw new Error('Missing tone guide');
  const slugs = themes.themes.map(themeSlug);
  if (new Set(slugs).size !== slugs.length) throw new Error('Duplicate theme workspace slug');
  return {brand,goals,toneGuide,themes};
}

// Do not follow existing symlinks, including output subdirectories. The file loader
// also checks the root/brand/week path; these checks protect generated descendants.
function safeOutput(workspace,relative) {
  if (!/^[\x20-\x7e]+$/.test(relative) || path.isAbsolute(relative) || relative.includes('\\') || relative.split('/').some(p=>p==='..'||p==='.'||!p)) throw new Error('Unsafe article path');
  let current = workspace;
  for (const part of relative.split('/')) {
    current = path.join(current,part);
    try { if (fs.lstatSync(current).isSymbolicLink()) throw new Error('Symlink article output rejected'); }
    catch(error) { if(error.code!=='ENOENT') throw error; }
  }
  return current;
}

function writeOutput(workspace,relative,value,step) {
  const target=safeOutput(workspace,relative);
  fs.mkdirSync(path.dirname(target),{recursive:true});
  fs.writeFileSync(target,value,{flag:'wx'});
  stamps.stamp({filePath:target,step});
  return relative;
}

function nextVersion(workspace,slug) {
  // Preserve earlier runs; each run gets a new revision, including interrupted runs.
  const major = '01';
  const names = DIRECTORIES.flatMap(dir=>fs.existsSync(path.join(workspace,dir))?fs.readdirSync(safeOutput(workspace,dir)):[]);
  let revision=1;
  while(names.some(name=>name.startsWith(`${slug}_v${major}.${revision}_`))) revision++;
  return `v${major}.${revision}`;
}

function requireText(value,step) {
  const text=typeof value==='string'?value:value && (value.report || value.content);
  if(typeof text!=='string'||!text.trim()) throw new Error(`${step} returned empty content`);
  return text;
}

// Final eligible versions are published to R2. The real R2 adapter is the
// default; a missing adapter never disables hosting. Checked before any model call so a
// missing configuration cannot waste a full drafting run.
function resolveImageHost(imageHost) {
  let adapter;
  try { adapter = imageHost || createR2ImageHost(); }
  catch (error) { throw new Error(`R2 image hosting must be configured before drafting: ${error.message}`); }
  if (!adapter || ['head','host','verify'].some(key=>typeof adapter[key]!=='function') || !adapter.bucket || !adapter.publicBase) {
    throw new Error('imageHost adapter must provide bucket, publicBase, head, host and verify');
  }
  return adapter;
}

function skillPrompt(step) {
  const location=path.join(__dirname,'../skills',step,'SKILL.md');
  return fs.readFileSync(location,'utf8');
}

async function runWeeklyDrafts(options={}) {
  const {root,slug,week,invoke,generateImage}=options;
  const input=loadApproved(options);
  const productionApproval=lifecycle.assertProductionApproval(input.themes);
  // Inspect every reuse source before creating any new output or invoking a model.
  const reusePlans=input.themes.themes.map(theme=>lifecycle.inspectReuse({root,slug,week,theme,articleSlug:themeSlug(theme)}));
  const hasNew=reusePlans.some(plan=>!plan);
  if(hasNew&&(typeof invoke!=='function'||typeof generateImage!=='function')) throw new Error('Explicit invoke and generateImage adapters required');
  const imageHost=hasNew?resolveImageHost(options.imageHost):null;
  // Load every skill before any output is written: incomplete installations stop here.
  const prompts=hasNew?Object.fromEntries(STEPS.map(([step])=>[step,skillPrompt(step)])):{};
  const gate=options.gate || require('./blog-draft-generator').runPublishGate;
  const articles=[];
  for(const theme of input.themes.themes) {
    const reusePlan=reusePlans[input.themes.themes.indexOf(theme)];
    if(reusePlan){articles.push(lifecycle.materializeReuse(reusePlan));continue;}
    const articleSlug=themeSlug(theme);
    const workspace=files.articleDir(root,slug,week,articleSlug);
    fs.mkdirSync(workspace,{recursive:true});
    const ignorePath=safeOutput(workspace,'.gitignore');
    const ignores=fs.existsSync(ignorePath)?fs.readFileSync(ignorePath,'utf8'):'';
    const requiredIgnores=['01.collect/','brand-config.json','audience-vocabulary.md'];
    const missingIgnores=requiredIgnores.filter(line=>!ignores.split(/\r?\n/).includes(line));
    if(missingIgnores.length) fs.appendFileSync(ignorePath,(ignores&&!ignores.endsWith('\n')?'\n':'')+missingIgnores.join('\n')+'\n');
    for(const dir of DIRECTORIES) fs.mkdirSync(safeOutput(workspace,dir),{recursive:true});
    const version=nextVersion(workspace,articleSlug);
    const stem=`${articleSlug}_${version}`;
    const outputs={};const imagePaths=[];const imageSources=[];
    let imageAuditPath;
    const configTarget=safeOutput(workspace,'brand-config.json');
    const brandConfig=require('./brand-config').buildBrandConfig({brand:input.brand,root,slug});
    // Derived files are refreshed from the current brand inputs on every run.
    fs.writeFileSync(configTarget,JSON.stringify(brandConfig,null,2)+'\n');
    safeOutput(workspace,'audience-vocabulary.md');
    const vocabulary=require('./audience-vocabulary').writeAudienceVocabularyFile({root,slug,workspaceDir:workspace});
    if(!vocabulary.written && vocabulary.code==='unwritable') throw new Error(vocabulary.reason);
    const context={brand:input.brand,goals:input.goals,toneGuide:input.toneGuide,theme,week,workspace,version,outputs,imagePaths,brandConfig,brand_config_path:configTarget,tone_guide_path:path.join(root,slug,'tone-guide.md'),audience_vocab_path:vocabulary.written?vocabulary.path:null};
    let factcheck;let gateResult;let reviewPassed=false;
    for(const [step,dir,suffix] of STEPS) {
      const result=await invoke({step,prompt:prompts[step],context});
      if(step==='BE-32') {
        if(!result||!Number.isInteger(result.errors)||result.errors<0) throw new Error('BE-32 factcheck must return nonnegative integer errors and report');
        factcheck={errors:result.errors};
      }
      if(step==='BE-73') {
        if(!result||typeof result.passed!=='boolean') throw new Error('BE-73 must return explicit passed boolean and report');
        reviewPassed=result.passed;
      }
      let text=requireText(result,step);
      if(step==='BE-71') {
        const cards=[];
        for(let i=0;i<imagePaths.length;i++) {
          const report=await auditCard({htmlPath:safeOutput(workspace,imageSources[i]),pngPath:safeOutput(workspace,imagePaths[i])});
          cards.push({html:imageSources[i],png:imagePaths[i],report});
        }
        const audit={schemaVersion:1,cards};
        imageAuditPath=writeOutput(workspace,`06.review/${stem}_71_card_geometry.json`,JSON.stringify(audit,null,2)+'\n','BE-71');
        text+='\n\n'+cards.map(card=>formatAuditMarkdown(card.report)).join('\n\n');
        context.cardGeometryAudit=audit;
      }
      if(step==='BE-61') {
        const tags=text.match(/<img\b[^>]*>/gi)||[];
        const referenced=tags.map(tag=>tag.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1]);
        if(!/<(?:html|article|div|p)\b/i.test(text) || !referenced.length || referenced.some(src=>!imagePaths.includes(src)) || !imagePaths.every(img=>referenced.includes(img))) {
          throw new Error('BE-61 HTML must reference only generated image paths with card sources');
        }
      }
      const relative=`${dir}/${stem}_${suffix}.${step==='BE-61'?'html':'md'}`;
      writeOutput(workspace,relative,text,step);
      outputs[step]={path:relative,content:text};
      if(step==='BE-71' && (!context.cardGeometryAudit.cards.length || context.cardGeometryAudit.cards.some(card=>card.report.passed!==true || !Array.isArray(card.report.errors) || card.report.errors.length))) {
        throw new Error('BE-71 card geometry BLOCK; see stamped audit: '+imageAuditPath);
      }
      if(step==='BE-32') {
        const polish=outputs['BE-33'].content;
        gateResult=await gate({brand:input.brand,toneGuide:input.toneGuide,content:polish,draft:{title:theme.title,body:polish},invoke:options.guardrailInvoke||invoke});
        if(!gateResult||typeof gateResult.passed!=='boolean'||!gateResult.verdict) throw new Error('Invalid publish gate result');
      }
      if(step==='BE-41') {
        const image=await generateImage({step,prompt:text,context});
        if(!image || Buffer.isBuffer(image) || typeof image.html!=='string' || !image.html.trim()) throw new Error('BE-41 image adapter must return {buffer: PNG Buffer, html: card HTML}; PNG-only geometry is unmeasurable');
        const buffer=image.buffer;
        if(!Buffer.isBuffer(buffer)) throw new Error('Image adapter must return PNG Buffer');
        const metadata=await require('sharp')(buffer).metadata();
        if(metadata.format!=='png'||!metadata.width||!metadata.height) throw new Error('Image adapter returned invalid PNG');
        imagePaths.push(writeOutput(workspace,`05.optimize/${stem}_41_images/01.png`,buffer,'BE-41'));
        imageSources.push(writeOutput(workspace,`05.optimize/${stem}_41_images/01.html`,image.html,'BE-41'));
      }
    }
    const eligible=gateResult.passed===true&&factcheck.errors===0&&reviewPassed;
    const article={keyword:theme.keyword,title:theme.title,position:theme.position,publish_date:theme.publish_date,version,gate:gateResult,factcheck,eligible,eligibility_reason:eligible?'gate passed, BE-32 errors=0, final review passed':`gate=${gateResult.passed}; fact errors=${factcheck.errors}; final review=${reviewPassed}`,files:{draft:outputs['BE-31'].path,polish:outputs['BE-33'].path,html:outputs['BE-61'].path,images:imagePaths,image_sources:imageSources,image_audit:imageAuditPath},published:null};
    article.production_approval=productionApproval;
    article.first_topic={keyword:theme.keyword,title:theme.title,source:productionApproval.thread,candidate_version:productionApproval.version};
    article.content_digest=lifecycle.articleContentDigest(workspace,article);
    article.version_history=[{version,kind:'initial',at:new Date().toISOString(),content_digest:article.content_digest}];
    const previousPath=safeOutput(workspace,'article.json');
    if(fs.existsSync(previousPath)){
      const previous=files.loadArticle(root,slug,week,articleSlug);
      article.version_history[0].kind='revised';
      article.first_topic=previous.first_topic===undefined?null:previous.first_topic;
      article.first_topic_status=article.first_topic?'recorded':'not-recorded';
      article.version_history=[...(previous.version_history||[]),{version:previous.version,kind:'superseded',content_digest:previous.content_digest||null,files:previous.files,at:new Date().toISOString()},...article.version_history];
      article.customer_decisions=previous.customer_decisions||[];
    }
    // Upload only now: every gate has passed and this exact version is about to be recorded.
    // Interrupted or ineligible runs upload nothing; hosting failure leaves article.json unwritten.
    const record=eligible?(await hostArticleImages({workspace,article,imageHost,mode:'apply'})).article:article;
    files.writeArticle(root,slug,week,articleSlug,record);
    articles.push(record);
  }
  return {slug,week,articles};
}

module.exports={runWeeklyDrafts,themeSlug,loadApproved,safeOutput,STEPS};

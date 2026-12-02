'use strict';
const fs=require('node:fs');
const files=require('./brand-files');
const stamps=require('./step-stamp');
const {loadApproved,themeSlug,safeOutput}=require('./weekly-proposal-drafts');
const lifecycle=require('./weekly-content-lifecycle');

function preparePublish(options={}) {
  const {root,slug,week}=options;
  const {themes}=loadApproved(options);
  const versioned=Boolean(themes.candidate_version||themes.candidateVersion);
  if(versioned) lifecycle.assertProductionApproval(themes);
  if(!themes.selection.slots.length) throw new Error('No selected article slots');
  const articles=themes.selection.slots.map(position=>{
    const theme=themes.themes.find(item=>item.position===position);
    if(!theme) throw new Error('Selected theme missing');
    const articleSlug=themeSlug(theme);
    const workspace=files.articleDir(root,slug,week,articleSlug);
    const article=files.loadArticle(root,slug,week,articleSlug);
    if(article.keyword!==theme.keyword||article.position!==position||article.publish_date!==theme.publish_date) throw new Error('Article does not match approved theme');
    if(article.eligible!==true||article.gate.passed!==true||article.factcheck.errors!==0) throw new Error('Article is not eligible for publishing');
    if(!article.files.images.length) throw new Error('Article images missing');
    if(versioned){
      const decision=(themes.customer_decisions||[]).filter(item=>Number(item.slot??item.position)===position).at(-1);
      const digest=lifecycle.articleContentDigest(workspace,article);
      if(!decision||decision.outcome!=='used'||!decision.by||!decision.at||!Number.isFinite(Date.parse(decision.at))
        ||!(decision.thread||decision.source)||decision.article_version!==article.version||decision.article_digest!==digest){
        throw new Error('Current customer used decision with matching version/digest integrity is required');
      }
    }
    for(const [relative,step] of [[article.files.draft,'BE-31'],[article.files.polish,'BE-33'],[article.files.html,'BE-61'],...article.files.images.map(p=>[p,'BE-41'])]) {
      const target=safeOutput(workspace,relative);
      const result=stamps.verify({filePath:target,step});
      if(result.status!=='succeeded') throw new Error(`Article integrity/stamp failed: ${relative}`);
      if(!fs.statSync(target).isFile()) throw new Error('Article output is not a file');
    }
    require('./card-audit-evidence').verifyCardAudit({article,resolveFile:relative=>safeOutput(workspace,relative)});
    // the current version must be hosted and still match the local files.
    // Local proof only; content_digest and customer decision checks above are unchanged.
    try { require('./r2-image-host').verifyHostedArticle({workspace,article}); }
    catch(error) {
      throw new Error(`Current version ${article.version} image hosting missing or stale (${error.message.replace(/^images-host: /,'')}); run: blogkit images-host --root ${root} --slug ${slug} --week ${week} --article ${articleSlug} --apply`);
    }
    return {...article,workspace};
  });
  return {slug,week,articles};
}
module.exports={preparePublish};

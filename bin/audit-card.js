#!/usr/bin/env node
'use strict';

const path = require('node:path');
const { auditCard, formatAuditMarkdown } = require('../lib/card-geometry');

function usage() {
  return 'Usage: audit-card --html PATH --png PATH [--format json|markdown]';
}

function parse(argv) {
  const options = { format: 'json' };
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (!['--html', '--png', '--format'].includes(flag) || !value || value.startsWith('--')) throw new Error(usage());
    const key = flag.slice(2);
    if (options[key] && key !== 'format') throw new Error(`Duplicate ${flag}\n${usage()}`);
    options[key] = value;
  }
  if (!options.html || !options.png || !['json', 'markdown'].includes(options.format)) throw new Error(usage());
  options.html = path.resolve(options.html);
  options.png = path.resolve(options.png);
  return options;
}

async function main(argv = process.argv.slice(2)) {
  const options = parse(argv);
  const report = await auditCard({ htmlPath: options.html, pngPath: options.png });
  process.stdout.write(options.format === 'markdown' ? `${formatAuditMarkdown(report)}\n` : `${JSON.stringify(report, null, 2)}\n`);
  if (!report.passed) process.exitCode = 1;
  return report;
}

if (require.main === module) main().catch(error => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 2;
});

module.exports = { main, parse };

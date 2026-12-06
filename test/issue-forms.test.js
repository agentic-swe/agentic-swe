'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Ajv = require('ajv/dist/2020').default;

const { parseYamlSubset } = require('./helpers/yaml-subset.cjs');
const { lintLine } = require('../scripts/claims-lint.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const TEMPLATE_DIR = path.join(REPO_ROOT, '.github', 'ISSUE_TEMPLATE');
const REPO_URL = 'https://github.com/agentic-swe/agentic-swe';
const BLOB_MAIN = `${REPO_URL}/blob/main/`;

const EXPECTED_CONTACT_LINKS = [
  `${REPO_URL}/discussions/categories/q-a`,
  `${REPO_URL}/discussions/categories/ideas`,
  `${REPO_URL}/security/advisories/new`,
  `${BLOB_MAIN}docs/skill-contribution.md`,
];

const REQUIRED_FIELDS = {
  'bug_report.yml': ['version', 'host', 'environment', 'steps', 'expected', 'actual'],
  'feature_request.yml': ['problem', 'proposal', 'area'],
  'docs_report.yml': ['location', 'problem'],
};

const TYPE_LABELS = ['bug', 'enhancement', 'documentation', 'question', 'dependencies'];

const ID = { type: 'string', pattern: '^[A-Za-z0-9_-]+$' };
const TEXT = { type: 'string', minLength: 1 };
const VALIDATIONS = {
  type: 'object',
  additionalProperties: false,
  properties: { required: { type: 'boolean' } },
};

function element(type, attributes, { id = true, validations = true } = {}) {
  const properties = { type: { const: type }, attributes };
  const required = ['type', 'attributes'];
  if (id) properties.id = ID;
  if (validations) properties.validations = VALIDATIONS;
  return { type: 'object', additionalProperties: false, required, properties };
}

function attrs(properties, required = ['label']) {
  return { type: 'object', additionalProperties: false, required, properties };
}

const ISSUE_FORM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'description', 'body'],
  properties: {
    name: TEXT,
    description: TEXT,
    title: { type: 'string' },
    labels: { type: 'array', minItems: 1, uniqueItems: true, items: TEXT },
    assignees: { type: 'array', items: TEXT },
    projects: { type: 'array', items: TEXT },
    type: TEXT,
    body: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        discriminator: { propertyName: 'type' },
        required: ['type'],
        properties: { type: { enum: ['markdown', 'textarea', 'input', 'dropdown', 'checkboxes'] } },
        oneOf: [
          element('markdown', attrs({ value: TEXT }, ['value']), { id: false, validations: false }),
          element(
            'textarea',
            attrs({ label: TEXT, description: TEXT, placeholder: TEXT, value: TEXT, render: TEXT }),
          ),
          element('input', attrs({ label: TEXT, description: TEXT, placeholder: TEXT, value: TEXT })),
          element(
            'dropdown',
            attrs({
              label: TEXT,
              description: TEXT,
              multiple: { type: 'boolean' },
              options: { type: 'array', minItems: 1, uniqueItems: true, items: TEXT },
              default: { type: 'integer', minimum: 0 },
            }, ['label', 'options']),
          ),
          element(
            'checkboxes',
            attrs({
              label: TEXT,
              description: TEXT,
              options: {
                type: 'array',
                minItems: 1,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['label'],
                  properties: { label: TEXT, required: { type: 'boolean' } },
                },
              },
            }, ['label', 'options']),
            { validations: false },
          ),
        ],
      },
    },
  },
};

const CONFIG_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['blank_issues_enabled', 'contact_links'],
  properties: {
    blank_issues_enabled: { type: 'boolean' },
    contact_links: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'url', 'about'],
        properties: { name: TEXT, url: { type: 'string', pattern: '^https://' }, about: TEXT },
      },
    },
  },
};

const ajv = new Ajv({ allErrors: true, strict: true, discriminator: true });
const validateForm = ajv.compile(ISSUE_FORM_SCHEMA);
const validateConfig = ajv.compile(CONFIG_SCHEMA);

function ajvMessages(errors) {
  return (errors || []).map((e) => `${e.instancePath || '/'} ${e.message}`);
}

/** Schema errors plus the rules GitHub enforces that JSON Schema cannot express. */
function formProblems(form) {
  if (!validateForm(form)) return ajvMessages(validateForm.errors);
  const problems = [];
  const ids = new Set();
  const labels = new Set();
  let inputs = 0;
  for (const [idx, el] of form.body.entries()) {
    if (el.type === 'markdown') continue;
    inputs += 1;
    if (el.id !== undefined) {
      if (ids.has(el.id)) problems.push(`/body/${idx} duplicate id "${el.id}"`);
      ids.add(el.id);
    }
    if (labels.has(el.attributes.label)) problems.push(`/body/${idx} duplicate label "${el.attributes.label}"`);
    labels.add(el.attributes.label);
    if (el.type === 'dropdown') {
      if (el.attributes.options.some((o) => o.trim().toLowerCase() === 'none')) {
        problems.push(`/body/${idx} "None" is reserved and cannot be a dropdown option`);
      }
      if (el.attributes.default !== undefined && el.attributes.default >= el.attributes.options.length) {
        problems.push(`/body/${idx} default index is out of range`);
      }
    }
  }
  if (inputs === 0) problems.push('/body needs at least one non-markdown element');
  return problems;
}

function configProblems(config) {
  return validateConfig(config) ? [] : ajvMessages(validateConfig.errors);
}

function read(rel) {
  return fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
}

function templateFiles() {
  return fs.readdirSync(TEMPLATE_DIR).sort();
}

function issueForms() {
  return templateFiles()
    .filter((f) => /\.ya?ml$/.test(f) && f !== 'config.yml')
    .map((file) => ({ file, form: parseYamlSubset(fs.readFileSync(path.join(TEMPLATE_DIR, file), 'utf8'), file) }));
}

function markdownTemplates() {
  return templateFiles()
    .filter((f) => f.endsWith('.md'))
    .map((file) => {
      const text = fs.readFileSync(path.join(TEMPLATE_DIR, file), 'utf8');
      const front = text.match(/^---\n([\s\S]*?)\n---\n/);
      return { file, text, front: front ? parseYamlSubset(front[1], file) : null };
    });
}

function config() {
  return parseYamlSubset(fs.readFileSync(path.join(TEMPLATE_DIR, 'config.yml'), 'utf8'), 'config.yml');
}

function documentedLabels() {
  const section = read('GOVERNANCE.md').split(/^### Label set$/m)[1];
  assert.ok(section, 'GOVERNANCE.md must have a "### Label set" section');
  const labels = new Set();
  for (const m of section.split(/^## /m)[0].matchAll(/^\|\s*`([^`]+)`\s*\|/gm)) labels.add(m[1]);
  return labels;
}

function templateLabels(front) {
  const { labels } = front;
  if (labels === undefined) return [];
  if (Array.isArray(labels)) return labels;
  return String(labels).split(',').map((l) => l.trim()).filter(Boolean);
}

function newIssueUrl(file) {
  return `${REPO_URL}/issues/new?template=${file}`;
}

test('issue template directory holds only forms, markdown templates, and config.yml', () => {
  for (const file of templateFiles()) {
    assert.match(file, /^[a-z0-9_]+\.(yml|md)$/, `unexpected file ${file} (use .yml, not .yaml)`);
  }
  assert.ok(fs.existsSync(path.join(TEMPLATE_DIR, 'config.yml')), 'config.yml is missing');
  assert.deepStrictEqual(
    issueForms().map((f) => f.file),
    Object.keys(REQUIRED_FIELDS).sort(),
    'every issue form needs a REQUIRED_FIELDS entry in this test',
  );
});

test('every issue form parses as strict YAML and matches the GitHub issue form schema', () => {
  for (const { file, form } of issueForms()) {
    assert.deepStrictEqual(formProblems(form), [], file);
  }
  for (const { file, front } of markdownTemplates()) {
    assert.ok(front, `${file}: missing front matter`);
    for (const key of ['name', 'about']) assert.ok(front[key], `${file}: front matter needs "${key}"`);
  }
});

test('issue forms mark the triage fields as required', () => {
  for (const { file, form } of issueForms()) {
    const byId = new Map(form.body.filter((el) => el.id).map((el) => [el.id, el]));
    for (const id of REQUIRED_FIELDS[file]) {
      assert.ok(byId.has(id), `${file}: missing field "${id}"`);
      assert.strictEqual(byId.get(id).validations?.required, true, `${file}: field "${id}" must be required`);
    }
  }
});

test('templates apply exactly one type label, and every label is in the GOVERNANCE label set', () => {
  const documented = documentedLabels();
  const all = [
    ...issueForms().map(({ file, form }) => ({ file, labels: templateLabels(form) })),
    ...markdownTemplates().map(({ file, front }) => ({ file, labels: templateLabels(front) })),
  ];
  for (const { file, labels } of all) {
    for (const l of labels) assert.ok(documented.has(l), `${file}: label "${l}" is not in GOVERNANCE.md ### Label set`);
    const types = labels.filter((l) => TYPE_LABELS.includes(l));
    assert.strictEqual(types.length, 1, `${file}: expected one type label, got ${JSON.stringify(types)}`);
  }
});

test('config.yml routes questions and ideas to Discussions and vulnerabilities to private advisories', () => {
  const cfg = config();
  assert.deepStrictEqual(configProblems(cfg), []);
  assert.strictEqual(cfg.blank_issues_enabled, false, 'blank issues stay off so reports include triage details');
  assert.deepStrictEqual(cfg.contact_links.map((l) => l.url).sort(), [...EXPECTED_CONTACT_LINKS].sort());
  for (const link of cfg.contact_links) {
    if (link.url.startsWith(BLOB_MAIN)) {
      const rel = link.url.slice(BLOB_MAIN.length);
      assert.ok(fs.existsSync(path.join(REPO_ROOT, rel)), `config.yml: ${link.url} points at a missing file`);
    }
  }
  const security = cfg.contact_links.find((l) => l.url.endsWith('/security/advisories/new'));
  assert.match(security.about, /privately/i);
  assert.match(security.about, /tampering/i);
  assert.match(security.about, /not open a public issue/i);
});

test('SUPPORT.md lists the same paths as the issue templates and contact links', () => {
  const support = read('SUPPORT.md');
  for (const url of EXPECTED_CONTACT_LINKS) {
    const rel = url.startsWith(BLOB_MAIN) ? url.slice(BLOB_MAIN.length) : null;
    assert.ok(
      support.includes(`(${url})`) || (rel && support.includes(`(${rel})`)),
      `SUPPORT.md does not link ${url}`,
    );
  }
  for (const file of templateFiles().filter((f) => f !== 'config.yml')) {
    assert.ok(support.includes(`(${newIssueUrl(file)})`), `SUPPORT.md does not link ${newIssueUrl(file)}`);
  }
  for (const m of support.matchAll(/\/issues\/new\?template=([^)\s]+)\)/g)) {
    assert.ok(fs.existsSync(path.join(TEMPLATE_DIR, m[1])), `SUPPORT.md links a missing template ${m[1]}`);
  }
  const contributing = read('CONTRIBUTING.md');
  for (const file of templateFiles().filter((f) => f !== 'config.yml')) {
    assert.ok(contributing.includes(`(.github/ISSUE_TEMPLATE/${file})`), `CONTRIBUTING.md does not link ${file}`);
  }
});

test('the bug form sends vulnerabilities to private reporting and questions to Discussions', () => {
  const bug = issueForms().find((f) => f.file === 'bug_report.yml').form;
  const intro = bug.body.find((el) => el.type === 'markdown').attributes.value;
  assert.match(intro, /Do not file it here/);
  assert.match(intro, /tampered with/, 'integrity reports go private too (incident tabletop 2026-12-05, gap 7)');
  assert.ok(intro.includes(`(${REPO_URL}/security/advisories/new)`));
  assert.ok(intro.includes(`(${REPO_URL}/discussions/categories/q-a)`));
});

test('template links are absolute, because relative links break inside an issue body', () => {
  for (const file of templateFiles()) {
    const text = fs.readFileSync(path.join(TEMPLATE_DIR, file), 'utf8');
    for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      assert.match(m[1], /^https:\/\//, `${file}: relative link ${m[1]}`);
    }
    for (const m of text.matchAll(/https:\/\/github\.com\/agentic-swe\/agentic-swe\/issues\/new\?template=([^)\s]+)/g)) {
      assert.ok(fs.existsSync(path.join(TEMPLATE_DIR, m[1])), `${file}: links a missing template ${m[1]}`);
    }
    for (const m of text.matchAll(/https:\/\/github\.com\/agentic-swe\/agentic-swe\/blob\/main\/([^)\s#]+)/g)) {
      assert.ok(fs.existsSync(path.join(REPO_ROOT, m[1])), `${file}: links a missing file ${m[1]}`);
    }
  }
});

test('issue templates pass every claims-lint rule', () => {
  const findings = [];
  for (const file of templateFiles()) {
    for (const [idx, line] of fs.readFileSync(path.join(TEMPLATE_DIR, file), 'utf8').split('\n').entries()) {
      for (const f of lintLine({ line, heading: '', generatedBlock: false, catalogTotal: null })) {
        findings.push(`${file}:${idx + 1} ${f.rule}`);
      }
    }
  }
  assert.deepStrictEqual(findings, []);
});

test('yaml-subset parser reads the supported subset', () => {
  const doc = parseYamlSubset(
    [
      '# comment',
      'name: Bug report',
      'flag: false',
      'quoted: "a: b # c"',
      "single: 'it''s'",
      'list:',
      '  - one',
      '  - key: value',
      '    nested:',
      '      deep: true',
      'text: |',
      '  line one',
      '',
      '  # not a comment',
      'strip: |-',
      '  kept',
      '',
    ].join('\n'),
  );
  assert.deepStrictEqual(doc, {
    name: 'Bug report',
    flag: false,
    quoted: 'a: b # c',
    single: "it's",
    list: ['one', { key: 'value', nested: { deep: true } }],
    text: 'line one\n\n# not a comment\n',
    strip: 'kept',
  });
});

test('yaml-subset parser rejects syntax a full YAML parser could read differently', () => {
  const cases = [
    ['a:\n\tb: c', /tab character/],
    ['---\na: b', /document markers|expected "key: value"/],
    ['a: &x b', /unsupported YAML syntax/],
    ['a: *x', /unsupported YAML syntax/],
    ['a: !!str b', /unsupported YAML syntax/],
    ['a: {b: c}', /unsupported YAML syntax/],
    ['a: [b, c]', /unsupported YAML syntax/],
    ['a: b\na: c', /duplicate key "a"/],
    ['a: b: c', /unquoted ": "/],
    ['a: b # comment', /inline comment/],
    ['a: yes', /ambiguous plain scalar/],
    ['a: No', /ambiguous plain scalar/],
    ['a: null', /ambiguous plain scalar/],
    ['a: 3.4.0', /numeric-looking/],
    ['a:\nb: c', /missing value/],
    ['a:\n- b', /sequence must be indented/],
    ['a: b\n  c: d', /unexpected indentation/],
    ['a: >\n  folded', /unsupported block scalar header/],
    ['a: "open', /unterminated/],
    ['- a', /top level must be a mapping/],
    ['', /empty document/],
  ];
  for (const [input, pattern] of cases) {
    assert.throws(() => parseYamlSubset(input), pattern, JSON.stringify(input));
  }
});

test('issue form checks reject invalid forms', () => {
  const valid = () => ({
    name: 'x',
    description: 'y',
    labels: ['bug'],
    body: [
      { type: 'markdown', attributes: { value: 'intro' } },
      { type: 'input', id: 'a', attributes: { label: 'A' }, validations: { required: true } },
      { type: 'dropdown', id: 'b', attributes: { label: 'B', options: ['one', 'two'] } },
    ],
  });
  assert.deepStrictEqual(formProblems(valid()), []);
  const mutations = [
    ['markdown with validations', (f) => { f.body[0].validations = { required: true }; }],
    ['markdown with an id', (f) => { f.body[0].id = 'm'; }],
    ['unknown top-level key', (f) => { f.about = 'old markdown key'; }],
    ['unknown element type', (f) => { f.body[1].type = 'text'; }],
    ['missing label', (f) => { delete f.body[1].attributes.label; }],
    ['bad id', (f) => { f.body[1].id = 'has space'; }],
    ['required as a string', (f) => { f.body[1].validations.required = 'true'; }],
    ['labels as a string', (f) => { f.labels = 'bug'; }],
    ['duplicate id', (f) => { f.body[2].id = 'a'; }],
    ['duplicate label', (f) => { f.body[2].attributes.label = 'A'; }],
    ['None option', (f) => { f.body[2].attributes.options.push('None'); }],
    ['default out of range', (f) => { f.body[2].attributes.default = 2; }],
    ['checkboxes with validations', (f) => {
      f.body.push({ type: 'checkboxes', id: 'c', attributes: { label: 'C', options: [{ label: 'ok' }] }, validations: { required: true } });
    }],
    ['markdown only', (f) => { f.body = [f.body[0]]; }],
    ['empty body', (f) => { f.body = []; }],
  ];
  for (const [name, mutate] of mutations) {
    const form = valid();
    mutate(form);
    assert.notDeepStrictEqual(formProblems(form), [], name);
  }
  assert.notDeepStrictEqual(configProblems({ blank_issues_enabled: 'false', contact_links: [] }), []);
  assert.notDeepStrictEqual(
    configProblems({ blank_issues_enabled: false, contact_links: [{ name: 'a', url: 'http://x', about: 'b' }] }),
    [],
  );
});

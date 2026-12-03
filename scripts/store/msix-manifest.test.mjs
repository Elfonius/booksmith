// MSIX manifest and packaging-script contract. Dependency-free: Node built-ins only.
// This test never calls makeappx and never touches the network.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const TEMPLATE_URL = new URL('../../packaging/msix/AppxManifest.template.xml', import.meta.url);
const SCRIPT_URL = new URL('./pack-msix.ps1', import.meta.url);
const template = readFileSync(TEMPLATE_URL, 'utf8');
const script = readFileSync(SCRIPT_URL, 'utf8');

const FILE_TYPES = ['.pdf', '.epub', '.cbz', '.cbr', '.txt', '.md', '.docx'];
const PLACEHOLDERS = [
  '{{IDENTITY_NAME}}',
  '{{PUBLISHER}}',
  '{{PUBLISHER_DISPLAY_NAME}}',
  '{{VERSION}}',
];

/**
 * A deliberately small well-formedness check: scan every tag, ignore the XML
 * declaration and comments, and require a matched stack of opening and closing
 * element names. Text content is ignored.
 */
function assertBalancedXml(xml) {
  const tagPattern = /<[^>]+>/g;
  const stack = [];
  let match;
  while ((match = tagPattern.exec(xml)) !== null) {
    const tag = match[0];
    if (tag.startsWith('<?') || tag.startsWith('<!')) continue;
    if (tag.startsWith('</')) {
      const name = tag.slice(2, -1).trim();
      assert.ok(stack.length > 0, `closing </${name}> has no opening tag`);
      const open = stack.pop();
      assert.equal(name, open, `closing </${name}> does not match <${open}>`);
      continue;
    }
    if (tag.endsWith('/>')) continue;
    const name = tag.slice(1, -1).trim().split(/\s+/)[0];
    assert.ok(name.length > 0, `empty tag name in ${tag}`);
    stack.push(name);
  }
  assert.deepEqual(stack, [], `unclosed tags: ${stack.join(', ')}`);
}

test('the manifest template is well-formed XML by simple tag balance', () => {
  assertBalancedXml(template);
  assert.match(template, /^<\?xml version="1\.0" encoding="utf-8"\?>/);
  assert.match(template, /<Package\b/);
  assert.match(template, /<\/Package>\s*$/);
});

test('the manifest declares the required namespaces and x64 architecture', () => {
  assert.match(
    template,
    /xmlns="http:\/\/schemas\.microsoft\.com\/appx\/manifest\/foundation\/windows10"/,
  );
  assert.match(
    template,
    /xmlns:uap="http:\/\/schemas\.microsoft\.com\/appx\/manifest\/uap\/windows10"/,
  );
  assert.match(
    template,
    /xmlns:rescap="http:\/\/schemas\.microsoft\.com\/appx\/manifest\/foundation\/windows10\/restrictedcapabilities"/,
  );
  assert.match(template, /IgnorableNamespaces="[^"]*\buap\b[^"]*\brescap\b[^"]*"/);
  assert.match(template, /<Identity\b[^>]*ProcessorArchitecture="x64"/);
});

test('the manifest has all four Partner Center placeholders', () => {
  for (const placeholder of PLACEHOLDERS) {
    assert.ok(template.includes(placeholder), `missing placeholder ${placeholder}`);
  }
});

test('the manifest declares all seven file type associations', () => {
  assert.match(template, /<uap:FileTypeAssociation Name="booksmith\.documents">/);
  for (const fileType of FILE_TYPES) {
    assert.ok(
      template.includes(`<uap:FileType>.${fileType.replace(/^\./, '')}</uap:FileType>`),
      `missing file type ${fileType}`,
    );
  }
});

test('the package and tile display names use the Store name BookSmith Reader', () => {
  const properties = template.match(/<Properties>([\s\S]*?)<\/Properties>/);
  assert.ok(properties, 'Properties element missing');
  assert.match(properties[1], /<DisplayName>BookSmith Reader<\/DisplayName>/);
  assert.doesNotMatch(properties[1], /<DisplayName>BookSmith<\/DisplayName>/);
  const visual = template.match(/<uap:VisualElements\b[^>]*>/);
  assert.ok(visual, 'uap:VisualElements opening tag missing');
  assert.match(visual[0], /\bDisplayName="BookSmith Reader"/);
  assert.match(template, /<uap:DisplayName>BookSmith documents<\/uap:DisplayName>/);
});

test('the manifest uses full-trust desktop entry point and only runFullTrust', () => {
  assert.match(template, /EntryPoint="Windows\.FullTrustApplication"/);
  assert.match(template, /<rescap:Capability Name="runFullTrust" \/>/);
  const capabilities = template.match(/<Capabilities>([\s\S]*?)<\/Capabilities>/);
  assert.ok(capabilities, 'Capabilities element missing');
  const names = [...capabilities[1].matchAll(/Capability\s+Name="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(names, ['runFullTrust']);
});

test('the packaging script does not sign or install anything', () => {
  assert.doesNotMatch(script, /signtool/i);
  assert.doesNotMatch(script, /cert/i);
  assert.doesNotMatch(
    script,
    /Add-AppxPackage|New-SelfSignedCertificate|Import-PfxCertificate|certutil/i,
  );
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createHudMcpServer } from '../src/server.mjs';

test('exposes aux_pane/global UI metadata, serves ui:// resource, and handles {} tool calls and calibration', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hud-srv-'));
  const htmlPath = path.join(tmp, 'app.html');
  fs.writeFileSync(htmlPath, '<!doctype html><html><head></head><body>HUD<script>boot()</script></body></html>');

  const convLogs = path.join(tmp, 'conv-1', '.system_generated', 'logs');
  fs.mkdirSync(convLogs, { recursive: true });
  fs.writeFileSync(
    path.join(convLogs, 'transcript.jsonl'),
    JSON.stringify({
      source: 'MODEL',
      model: 'gemini-4-carbon-medium',
      input_tokens: 10000,
      cache_read_tokens: 40000,
      output_tokens: 1000,
      created_at: new Date().toISOString(),
    }),
  );

  const server = createHudMcpServer({ brainDir: tmp, dataDir: tmp, appHtmlPath: htmlPath });
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  const { tools } = await client.listTools();
  const openTool = tools.find((t) => t.name === 'open_usage_hud');
  assert.equal(openTool._meta.ui.resourceUri, 'ui://usage-hud/app.html');
  assert.equal(openTool._meta['com.google.antigravity/ui'].entrypoints[0].type, 'aux_pane');

  const pollTool = tools.find((t) => t.name === 'poll_usage');
  assert.deepEqual(pollTool._meta.ui.visibility, ['app']);

  const res = await client.callTool({ name: 'open_usage_hud', arguments: {} });
  assert.equal(typeof res.structuredContent.window5h.quotaPct, 'number');
  assert.equal(res.structuredContent.window5h.effectiveTokens, 15000);

  const calRes = await client.callTool({
    name: 'update_calibration',
    arguments: { officialPct5h: 50 },
  });
  assert.equal(calRes.structuredContent.window5h.limitTokens, 30000);
  assert.equal(calRes.structuredContent.window5h.quotaPct, 50);

  const resource = await client.readResource({ uri: 'ui://usage-hud/app.html' });
  const servedHtml = resource.contents[0].text;
  assert.equal(resource.contents[0].mimeType, 'text/html;profile=mcp-app');
  assert.match(servedHtml, /__INITIAL_HUD_SNAPSHOT__/);
  assert.match(servedHtml, /"effectiveTokens":15000/);
  assert.ok(servedHtml.indexOf('__INITIAL_HUD_SNAPSHOT__') < servedHtml.indexOf('<script>boot()</script>'));
  await client.close();
});


test('serves multi-provider snapshots (gemini, claude, codex) and supports per-provider switching & calibration', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hud-srv-tri-'));
  const htmlPath = path.join(tmp, 'app.html');
  fs.writeFileSync(htmlPath, '<!doctype html><html><head></head><body>HUD<script>boot()</script></body></html>');

  const brainDir = path.join(tmp, 'brain');
  const claudeDir = path.join(tmp, 'claude');
  const codexDir = path.join(tmp, 'codex');

  const cldProj = path.join(claudeDir, 'projects', 'p1');
  fs.mkdirSync(cldProj, { recursive: true });
  fs.writeFileSync(
    path.join(cldProj, 's1.jsonl'),
    JSON.stringify({
      type: 'assistant',
      timestamp: new Date().toISOString(),
      message: {
        id: 'm1',
        model: 'claude-opus-5-5',
        usage: {
          input_tokens: 20_000,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
          output_tokens: 5_000,
        },
      },
    }),
  );

  const server = createHudMcpServer({
    brainDir,
    claudeDir,
    codexDir,
    dataDir: path.join(tmp, 'data'),
    appHtmlPath: htmlPath,
  });
  const client = new Client({ name: 'tri-client', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  const openRes = await client.callTool({ name: 'open_usage_hud', arguments: {} });
  assert.ok(openRes.structuredContent.providers.gemini);
  assert.ok(openRes.structuredContent.providers.claude);
  assert.ok(openRes.structuredContent.providers.codex);
  assert.equal(openRes.structuredContent.providers.claude.window5h.effectiveTokens, 25_000);

  // Switch activeProvider to claude and calibrate claude 5h at 50% -> limit5h = 50_000
  const calRes = await client.callTool({
    name: 'update_calibration',
    arguments: {
      provider: 'claude',
      activeProvider: 'claude',
      officialPct5h: 50,
      miniBarExpanded: true,
    },
  });
  assert.equal(calRes.structuredContent.activeProvider, 'claude');
  assert.equal(calRes.structuredContent.config.miniBarExpanded, true);
  assert.equal(calRes.structuredContent.providers.claude.window5h.limitTokens, 50_000);
  assert.equal(calRes.structuredContent.providers.claude.window5h.quotaPct, 50);
  // Top-level alias mirrors activeProvider ('claude')
  assert.equal(calRes.structuredContent.window5h.quotaPct, 50);

  await client.close();
});

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { McpServer } from '@modelcontextprotocol/server';
import type { SkillCatalog } from '@modelcontextprotocol/server/ext/skills';
import { loadSkills } from '@modelcontextprotocol/server/ext/skills/node';

const SKILLS_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'skills');

async function loadCatalog(): Promise<SkillCatalog | null> {
  try {
    return await loadSkills(SKILLS_ROOT);
  } catch {
    console.error('Fastmail MCP server: skills folder not served');
    return null;
  }
}

const catalog = await loadCatalog();

export function attachSkills(mcp: McpServer): void {
  if (!catalog) return;
  catalog.attach(mcp);
  mcp.server.registerCapabilities({ resources: { listChanged: false } });
}

import { renderSkillsMcpView } from './skills.js';

export async function render(root, ctx) {
  return renderSkillsMcpView(root, ctx, 'mcp');
}

// claude.ai の画面を開く仕事場の Claude 欄（無料のアカウントでも使える）。
import type { Profile } from '../../../shared/types';

export function WebClaudePanel({ active, profile }: { active: boolean; profile: Profile }) {
  return (
    <section className={`panel${active ? ' on' : ''}`} id="p-claude-web" role="tabpanel" aria-labelledby="tab-claude">
      <div className="empty-chat">
        <p>{`「${profile.name}」は、claude.ai の画面をここに開く仕事場です。`}</p>
      </div>
    </section>
  );
}

// Claude のアカウントの見分け（会社＝濃いオレンジ／個人＝紫苑色）。
import { createContext, useContext } from 'react';
import type { AccountKind, Profile, PublicSettings } from '../../../shared/types';
import { KIND_LABEL } from './format';

export interface Account {
  settings: PublicSettings;
  profileOf(id?: string): Profile | null;
  kindOf(id?: string): AccountKind;
}

export function makeAccount(settings: PublicSettings): Account {
  const profileOf = (id?: string) => settings.profiles.find((p) => p.id === (id || settings.activeProfile)) || null;
  const kindOf = (id?: string): AccountKind => (profileOf(id)?.kind === 'personal' ? 'personal' : 'work');
  return { settings, profileOf, kindOf };
}

export const AccountContext = createContext<Account | null>(null);
export function useAccount(): Account {
  const a = useContext(AccountContext);
  if (!a) throw new Error('AccountContext がありません');
  return a;
}

// アカウントの札。text は（会社／個人, アカウント）から札の文字を作る
export function AcctChip({ profileId, text, id }: { profileId?: string; text: (kind: string, p: Profile | null) => string; id?: string }) {
  const { kindOf, profileOf } = useAccount();
  const k = kindOf(profileId);
  return <span className={`acct-chip ${k}`} id={id}>{text(KIND_LABEL[k], profileOf(profileId))}</span>;
}

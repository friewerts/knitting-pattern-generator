import { useEffect, useState } from 'react';
import { CloudAlert, CloudCheck, CloudOff, LogIn, LogOut, RefreshCw } from 'lucide-react';
import { formatDate, useLang, useT, type TFunction } from '../i18n';
import { signIn, signOut, syncNow, useAccount, type SyncStatus } from '../sync/account';
import type { AccountUser } from '../sync/auth';
import type { Lang } from '../model/stitches';
import { Menu, MenuItem } from '../ui/Menu';
import { Dialog } from '../ui/Dialog';
import { Switch } from '../ui/Controls';

function Avatar({ user }: { user: AccountUser }) {
  const [broken, setBroken] = useState(false);
  if (user.picture && !broken) {
    return <img className="avatar" src={user.picture} alt="" referrerPolicy="no-referrer" onError={() => setBroken(true)} />;
  }
  const initial = (user.name || user.email || '?').trim().charAt(0).toUpperCase() || '?';
  return (
    <span className="avatar" aria-hidden="true">
      {initial}
    </span>
  );
}

function SyncIcon({ status, size = 16 }: { status: SyncStatus; size?: number }) {
  if (status === 'syncing') return <RefreshCw size={size} className="spin" />;
  if (status === 'offline') return <CloudOff size={size} />;
  if (status === 'error') return <CloudAlert size={size} />;
  return <CloudCheck size={size} />;
}

function statusText(t: TFunction, lang: Lang, status: SyncStatus, lastSyncAt: number | null): string {
  if (status === 'syncing') return t('sync.syncing');
  if (status === 'offline') return t('sync.offline');
  if (status === 'error') return t('sync.error');
  if (!lastSyncAt) return t('sync.pending');
  const minutes = Math.floor((Date.now() - lastSyncAt) / 60_000);
  const time = minutes < 1 ? t('sync.justNow') : minutes < 60 ? t('sync.minutesAgo', { n: minutes }) : formatDate(lastSyncAt, lang);
  return t('sync.done', { time });
}

/** Anmelden bzw. Konto-Menü mit Synchronisierungsstand (nur, wenn ein Login eingerichtet ist). */
export function AccountButton() {
  const t = useT();
  const lang = useLang((s) => s.lang);
  const status = useAccount((s) => s.status);
  const user = useAccount((s) => s.user);
  const sync = useAccount((s) => s.sync);
  const lastSyncAt = useAccount((s) => s.lastSyncAt);
  const [signOutOpen, setSignOutOpen] = useState(false);
  const [removeLocal, setRemoveLocal] = useState(false);
  const [, setNow] = useState(0);

  // Relative Zeitangabe aktuell halten
  useEffect(() => {
    if (status !== 'signed-in') return;
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, [status]);

  if (status === 'unavailable') return null;

  if (status === 'signed-out' || status === 'signing-in') {
    return (
      <button type="button" className="btn" onClick={() => void signIn()} disabled={status === 'signing-in'} title={t('account.signInHint')}>
        <LogIn size={18} />
        <span>{status === 'signing-in' ? t('account.signingIn') : t('account.signIn')}</span>
      </button>
    );
  }

  if (status === 'expired') {
    return (
      <button type="button" className="btn btn-attention" onClick={() => void signIn()} title={t('account.expired')}>
        <CloudAlert size={18} />
        <span>{t('account.reSignIn')}</span>
      </button>
    );
  }

  if (!user) return null;
  const name = user.name || user.email || '';
  const text = statusText(t, lang, sync, lastSyncAt);

  return (
    <>
      <Menu
        trigger={(p) => (
          <button type="button" className={`account-btn sync-${sync}`} aria-label={t('account.menu', { name })} title={text} {...p}>
            <Avatar user={user} />
            <span className="account-sync">
              <SyncIcon status={sync} size={14} />
            </span>
          </button>
        )}
      >
        {(close) => (
          <>
            <div className="account-head">
              <Avatar user={user} />
              <div>
                <strong>{name}</strong>
                {user.email && user.email !== name && <span>{user.email}</span>}
              </div>
            </div>
            <div className={`account-status sync-${sync}`} role="status">
              <SyncIcon status={sync} />
              <span>{text}</span>
            </div>
            <div className="menu-sep" />
            <MenuItem icon={<RefreshCw size={17} />} onClick={() => (close(), void syncNow())} disabled={sync === 'syncing'}>
              {t('sync.now')}
            </MenuItem>
            <MenuItem icon={<LogOut size={17} />} onClick={() => (close(), setRemoveLocal(false), setSignOutOpen(true))}>
              {t('account.signOut')}
            </MenuItem>
          </>
        )}
      </Menu>
      <Dialog
        open={signOutOpen}
        onClose={() => setSignOutOpen(false)}
        title={t('account.signOutTitle')}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setSignOutOpen(false)}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className={`btn ${removeLocal ? 'btn-danger' : 'btn-primary'}`}
              onClick={() => {
                setSignOutOpen(false);
                void signOut(removeLocal);
              }}
            >
              <LogOut size={17} />
              {t('account.signOut')}
            </button>
          </>
        }
      >
        <p>{t('account.signOutText')}</p>
        <Switch checked={removeLocal} onChange={setRemoveLocal}>
          {t('account.removeLocal')}
        </Switch>
      </Dialog>
    </>
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router';
import { ApiError, forgetSeen, get, post, whenSignedOut } from './api';
import { uploadWaiting, useCaptures } from './offline';
import { ContactPage, NewContactPage } from './pages/ContactPage';
import { ContactsPage } from './pages/ContactsPage';
import { DashboardPage } from './pages/DashboardPage';
import { HistoryPage } from './pages/HistoryPage';
import { LoginPage } from './pages/LoginPage';
import { ScannerPage } from './pages/ScannerPage';
import { ScanPage } from './pages/ScanPage';
import { SettingsPage } from './pages/SettingsPage';
import type { User } from './types';
import { Empty, Loading, SessionContext, useSession, useToast } from './ui';

const NAV = [
  { to: '/', icon: 'bi-grid-1x2-fill', label: 'Dashboard' },
  { to: '/scan', icon: 'bi-camera', label: 'Scan Business Card' },
  { to: '/contacts', icon: 'bi-person-vcard', label: 'All Contacts' },
  { to: '/history', icon: 'bi-clock-history', label: 'Scan History' },
  { to: '/settings', icon: 'bi-gear', label: 'Settings' },
];

/** Uploads waiting captures on opening, on reconnecting, on returning to the app, and every 30 seconds.
 *  This does not rely on background sync, which iPhones do not support. */
function useUploader(user: User | null, setOffline: (offline: boolean) => void) {
  const waiting = useCaptures(user?.id).filter((c) => !c.problem).length;
  const toast = useToast();
  const running = useRef(false);
  const run = useCallback(async (opening = false) => {
    if (!user || running.current) return;
    running.current = true;
    try {
      const done = await uploadWaiting(user.id);
      if (done.length) toast(`${done.length === 1 ? 'One saved card was' : `${done.length} saved cards were`} uploaded. Review ${done.length === 1 ? 'it' : 'them'} in Scan History.`);
      if (opening) return; // App is already asking the server who is signed in
      setOffline(!(await get('/auth/me').then(() => true, (e) => !(e instanceof ApiError && e.offline))));
    } finally {
      running.current = false;
    }
  }, [user, toast, setOffline]);
  useEffect(() => {
    void run(true);
    const back = () => void run();
    const visible = () => { if (document.visibilityState === 'visible') void run(); };
    const lost = () => setOffline(true);
    window.addEventListener('online', back);
    window.addEventListener('offline', lost);
    document.addEventListener('visibilitychange', visible);
    return () => {
      window.removeEventListener('online', back);
      window.removeEventListener('offline', lost);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [run, setOffline]);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void run(), 30_000);
    return () => clearInterval(timer);
  }, [waiting, run]);
}

function Shell() {
  const { user, offline, signOut } = useSession();
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  const waiting = useCaptures(user.id).length;
  useEffect(() => { setOpen(false); window.scrollTo(0, 0); }, [pathname]);
  // Phones open on the camera. The dashboard is one tap away, and on computers it comes first.
  const navigate = useNavigate();
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    if (pathname === '/' && window.matchMedia('(max-width: 767.98px)').matches) navigate('/scan', { replace: true });
  }, [pathname, navigate]);
  const active = [...NAV].reverse().find((n) => (n.to === '/' ? pathname === '/' : pathname.startsWith(n.to))) ?? (pathname.startsWith('/scans') ? NAV[3] : undefined);
  const here = pathname.startsWith('/scans') ? NAV[3] : active;

  return (
    <div className={`lh-layout ${pathname === '/scan' ? 'is-scanning' : ''}`}>
      <div className={`lh-sidebar-backdrop ${open ? 'active' : ''}`} onClick={() => setOpen(false)} />
      <aside className={`lh-sidebar ${open ? 'open' : ''}`} id="sidebar">
        <div className="lh-sidebar-brand">
          <div className="lh-brand-logo"><i className="bi bi-person-vcard" aria-hidden /></div>
          <div className="lh-brand-text"><span className="lh-brand-name">CardCapture</span><span className="lh-brand-subtitle">Business card contacts</span></div>
        </div>
        <nav className="lh-sidebar-nav" aria-label="CardCapture">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.to === '/' || n.to === '/scan'} className={() => `lh-nav-item ${here === n ? 'active' : ''}`} aria-current={here === n ? 'page' : undefined}>
              <i className={`bi ${n.icon}`} aria-hidden /><span className="lh-nav-label cc-grow">{n.label}</span>
              {n.to === '/scan' && waiting > 0 && <span className="cc-nav-count" title="Cards waiting to upload">{waiting}</span>}
            </NavLink>
          ))}
        </nav>
        <div className="lh-sidebar-footer">
          <div className="lh-user-card">
            <div className="lh-user-avatar" aria-hidden>{user.name[0]?.toUpperCase()}</div>
            <div className="lh-user-info"><span className="lh-user-name">{user.name}</span><span className="lh-user-role">{user.role === 'admin' ? 'Admin' : 'Team member'}</span></div>
          </div>
          <button type="button" className="lh-logout-btn" onClick={signOut}><i className="bi bi-box-arrow-right" aria-hidden /><span>Log Out</span></button>
        </div>
      </aside>
      <div className="lh-main-wrapper">
        <header className="lh-topbar">
          <div className="lh-topbar-left">
            <button type="button" className="lh-menu-toggle" onClick={() => setOpen(!open)} aria-label="Menu" aria-expanded={open} aria-controls="sidebar"><i className="bi bi-list" aria-hidden /></button>
            <nav className="lh-breadcrumb" aria-label="Breadcrumb">
              <Link to="/"><i className="bi bi-person-vcard" aria-hidden /> CardCapture</Link>
              {here && here.to !== '/' && <><span className="lh-breadcrumb-sep"><i className="bi bi-chevron-right" aria-hidden /></span><span className="lh-breadcrumb-current">{here.label}</span></>}
            </nav>
          </div>
          <div className="lh-topbar-right">
            {offline && <span className="lh-badge lh-badge-warning"><i className="bi bi-wifi-off" aria-hidden /> Offline</span>}
            {pathname !== '/scan' && <Link to="/scan" className="lh-btn lh-btn-primary lh-btn-sm"><i className="bi bi-camera" aria-hidden /> Scan</Link>}
          </div>
        </header>
        <main className="lh-content">
          <Routes>
            <Route path="/" element={<DashboardPage />} />
            <Route path="/scan" element={<ScannerPage />} />
            <Route path="/scans/:id" element={<ScanPage key={pathname} />} />
            <Route path="/contacts" element={<ContactsPage />} />
            <Route path="/contacts/new" element={user.role === 'admin' ? <NewContactPage /> : <Navigate to="/contacts" replace />} />
            <Route path="/contacts/:id" element={<ContactPage key={pathname} />} />
            <Route path="/history" element={<HistoryPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/login" element={<Navigate to="/" replace />} />
            <Route path="*" element={<Empty icon="bi-signpost-split">There is nothing at this address. <Link to="/">Go to the dashboard</Link></Empty>} />
          </Routes>
        </main>
      </div>
    </div>
  );
}

const REMEMBERED = 'cardcapture.user';
const remembered = (): User | null => {
  try { return JSON.parse(localStorage.getItem(REMEMBERED) ?? 'null'); } catch { return null; }
};

export function App() {
  // Whoever used the app last sees it at once. The server still checks every request, so an ended session goes to the sign-in page.
  const [user, setUser] = useState<User | null>(remembered);
  const [checking, setChecking] = useState(true);
  const [offline, setOffline] = useState(false);
  const navigate = useNavigate();

  const signedIn = useCallback((next: User | null) => {
    setUser((now) => (JSON.stringify(now) === JSON.stringify(next) ? now : next));
    if (!next) forgetSeen();
    // Only the user's own name and role, so the scanner can open without a connection.
    if (next) localStorage.setItem(REMEMBERED, JSON.stringify(next));
    else localStorage.removeItem(REMEMBERED);
  }, []);

  useEffect(() => {
    whenSignedOut(() => signedIn(null));
    void get<User>('/auth/me').then(signedIn, (error) => {
      if (error instanceof ApiError && error.offline) setOffline(true); else signedIn(null);
    }).finally(() => setChecking(false));
  }, [signedIn]);
  useUploader(user, setOffline);

  if (!user && checking) return <Loading />;
  if (!user) return <LoginPage onSignedIn={signedIn} offline={offline} />;
  const signOut = async () => { await post('/auth/logout').catch(() => {}); signedIn(null); navigate('/'); };
  return <SessionContext value={{ user, offline, signOut }}><Shell /></SessionContext>;
}

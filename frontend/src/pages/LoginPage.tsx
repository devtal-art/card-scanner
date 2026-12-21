import { useEffect, useState, type FormEvent } from 'react';
import { messageOf, post } from '../api';
import type { User } from '../types';
import { Alert } from '../ui';

export function LoginPage({ onSignedIn, offline }: { onSignedIn: (user: User) => void; offline: boolean }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { document.title = 'Sign in - CardCapture'; }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      onSignedIn(await post<User>('/auth/login', { email, password }));
    } catch (e) {
      setError(messageOf(e));
      setBusy(false);
    }
  };
  return (
    <main className="cc-login">
      <div className="cc-login-brand"><div className="lh-brand-logo"><i className="bi bi-person-vcard" aria-hidden /></div><h1>CardCapture</h1><p>Business cards into shared contacts</p></div>
      <form className="cc-login-card" onSubmit={submit}>
        <h2>Sign in to your account</h2>
        {offline && !error && <Alert tone="warning">CardCapture could not be reached. Connect to sign in.</Alert>}
        {error && <Alert tone="danger">{error}</Alert>}
        <div className="lh-form-group"><label className="lh-label" htmlFor="email">Email address</label><input id="email" type="email" className="lh-input" autoComplete="username" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} /></div>
        <div className="lh-form-group"><label className="lh-label" htmlFor="password">Password</label><input id="password" type="password" className="lh-input" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></div>
        <button type="submit" className="lh-btn lh-btn-primary cc-block" disabled={busy}>{busy && <span className="lh-spinner" aria-hidden />}Sign in</button>
      </form>
    </main>
  );
}

import { Link } from 'react-router';
import { get, query } from '../api';
import type { ScanRow } from '../types';
import { cardTypeLabel, Empty, Loaded, PageHeader, StatusBadge, useLoad, useSession, when } from '../ui';

interface Stats { totalContacts: number; scannedToday: number; pendingReviews: number; recentScans: ScanRow[] }

export function DashboardPage() {
  const { user } = useSession();
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const stats = useLoad(() => get<Stats>(`/dashboard/stats?${query({ since: midnight.toISOString() })}`), [], 'dashboard');
  const mine = user.role === 'admin' ? '' : 'Your ';
  const label = (text: string) => (mine ? mine + text.toLowerCase() : text);
  return (
    <>
      <PageHeader icon="bi-grid-1x2" title="Dashboard" desc="Scan a card, check the details, and share the contact with your team."
        actions={<Link to="/scan" className="lh-btn lh-btn-primary lh-btn-lg cc-scan-cta"><i className="bi bi-camera" aria-hidden /> Scan a card</Link>} />
      <Loaded from={stats}>{(s) => (
        <div className="lh-dash">
          <section className="lh-dash-stats cc-stats" aria-label="Overview">
            {([
              ['Total contacts', s.totalContacts, 'bi-person-vcard', 'blue', '/contacts'], [label('Cards scanned today'), s.scannedToday, 'bi-camera', 'green', '/history'],
              [label('Pending reviews'), s.pendingReviews, 'bi-eye', 'yellow', '/history?status=review_required,duplicate_review'],
            ] as const).map(([name, value, icon, tone, to]) => (
              <Link key={name} to={to} className="lh-dash-stat cc-stat">
                <span className={`lh-dash-stat-icon lh-tone-${tone}`}><i className={`bi ${icon}`} aria-hidden /></span>
                <span><span className="lh-dash-stat-value">{value}</span><span className="lh-dash-stat-label">{name}</span></span>
              </Link>
            ))}
          </section>
          <section>
            <div className="cc-section-head"><h2 className="lh-dash-title">{user.role === 'admin' ? 'Recent scans' : 'Your recent scans'}</h2>{s.recentScans.length > 0 && <Link to="/history">See all</Link>}</div>
            {s.recentScans.length ? <div className="lh-dash-recent">{s.recentScans.map((scan) => <ScanTile key={scan.id} scan={scan} />)}</div>
              : <Empty icon="bi-camera">No cards scanned yet. <Link to="/scan">Scan your first card</Link></Empty>}
          </section>
        </div>
      )}</Loaded>
    </>
  );
}

function ScanTile({ scan }: { scan: ScanRow }) {
  return (
    <Link to={`/scans/${scan.id}`} className="lh-dash-recent-item">
      <Thumb src={scan.thumbnail} />
      <span className="lh-dash-recent-body">
        <span className="lh-dash-recent-name">{scan.name || scan.company || cardTypeLabel(scan.cardType)}</span>
        <span className="lh-dash-recent-time">{when(scan.createdAt)}</span>
        <span><StatusBadge status={scan.status} /></span>
      </span>
      <i className="bi bi-chevron-right" aria-hidden />
    </Link>
  );
}
export function Thumb({ src }: { src: string }) {
  return <span className="cc-thumb">{src ? <img src={src} alt="" loading="lazy" /> : <i className="bi bi-image" aria-hidden />}</span>;
}

import React, { useState } from 'react';
import type { SavingsBucket } from '../types';
import { formatDollars, formatTokens } from '../utils/formatters';
import { useSavings } from '../hooks/useSavings';

const RANGES = [7, 30, 90] as const;

interface SavingsPageProps {
  header: React.ReactNode;
  project: string;
}

function BucketTable({ title, buckets }: { title: string; buckets: SavingsBucket[] }) {
  if (buckets.length === 0) return null;
  return (
    <table className="savings-table">
      <thead>
        <tr>
          <th scope="col">{title}</th>
          <th scope="col" className="savings-num">Tokens saved (estimate)</th>
          <th scope="col" className="savings-num">Dollars saved (estimate)</th>
        </tr>
      </thead>
      <tbody>
        {buckets.map(bucket => (
          <tr key={bucket.label}>
            <td>{bucket.label}</td>
            <td className="savings-num">{formatTokens(bucket.tokensSaved)}</td>
            <td className="savings-num">{formatDollars(bucket.dollarsSaved)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function SavingsPage({ header, project }: SavingsPageProps) {
  const [days, setDays] = useState<number>(30);
  const { report, error } = useSavings(project, days);

  return (
    <div className="session-list">
      <div className="session-list-content">
        {header}
        <div className="savings-range" role="group" aria-label="Time range">
          {RANGES.map(range => (
            <button
              key={range}
              className={`view-tab${days === range ? ' active' : ''}`}
              aria-pressed={days === range}
              onClick={() => setDays(range)}
            >
              {range} days
            </button>
          ))}
        </div>
        {error && <div className="card-delete-error" role="alert">Could not load savings: {error}</div>}
        {!report && !error && <div className="session-list-empty">Loading savings…</div>}
        {report && (
          <>
            <div className="savings-total">
              <div className="savings-total-number">{formatTokens(report.total.tokensSaved)}</div>
              <div className="savings-total-label">estimated tokens saved{project ? ` in ${project}` : ''}</div>
              <div className="savings-total-dollars">
                about {formatDollars(report.total.dollarsSaved)} <span className="savings-estimate">estimate</span>
              </div>
            </div>
            <p className="savings-explanation">{report.explanation}</p>
            {report.total.observations === 0 && (
              <div className="session-list-empty">
                No notes with recorded work in the last {report.days} days, so there is nothing to count yet.
              </div>
            )}
            <BucketTable title="Project" buckets={report.perProject} />
            <BucketTable title="Day" buckets={report.perDay} />
            {report.unmeasuredObservations > 0 && (
              <p className="savings-footnote">
                {report.unmeasuredObservations.toLocaleString('en-US')} more notes recorded no work tokens, so they are not counted.
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}

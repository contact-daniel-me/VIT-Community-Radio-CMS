import React from 'react';
import { Link } from 'react-router-dom';

export function MetricCardSkeleton() {
  return (
    <div className="card fade-in dash-metric-card" aria-hidden="true">
      <div
        className="dash-metric-icon episode-skeleton-line"
        style={{ background: 'var(--line, #e2e8f0)', opacity: 0.6 }}
      />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          className="episode-skeleton-line"
          style={{
            height: '22px',
            width: '46px',
            background: 'var(--line, #e2e8f0)',
            borderRadius: '4px',
            marginBottom: '6px',
            opacity: 0.6,
          }}
        />
        <div
          className="episode-skeleton-line"
          style={{
            height: '11px',
            width: '84px',
            background: 'var(--line, #e2e8f0)',
            borderRadius: '4px',
            opacity: 0.5,
          }}
        />
      </div>
    </div>
  );
}

export function MetricCard({
  title,
  value,
  status,
  icon,
  to,
}: {
  title: string;
  value: number | string;
  status?: 'booked' | 'approved' | 'audio' | 'final' | 'qc' | 'total';
  icon?: React.ReactNode;
  to?: string;
}) {
  let statusClass = 'metric-blue';
  if (status === 'booked') statusClass = 'metric-blue';
  if (status === 'approved') statusClass = 'metric-orange';
  if (status === 'audio') statusClass = 'metric-pink';
  if (status === 'final') statusClass = 'metric-pink';
  if (status === 'qc') statusClass = 'metric-green';
  if (status === 'total') statusClass = 'metric-purple';

  const content = (
    <>
      {icon && <div className={`dash-metric-icon ${statusClass}`}>{icon}</div>}
      <div className="dash-metric-body">
        <div className="dash-metric-value">{value}</div>
        <div className="dash-metric-label">{title}</div>
      </div>
    </>
  );

  const className = 'card fade-in hover-raise dash-metric-card';

  if (to) {
    return (
      <Link to={to} className={className}>
        {content}
      </Link>
    );
  }

  return <div className={className}>{content}</div>;
}

export function CompactEmptyState({
  message,
  actionText,
  actionLink,
}: {
  message: string;
  actionText?: string;
  actionLink?: string;
}) {
  return (
    <div className="dash-empty">
      <p style={{ margin: 0 }}>✓ {message}</p>
      {actionText && actionLink && (
        <div style={{ marginTop: '0.6rem' }}>
          <Link to={actionLink} className="btn btn-outline small">
            {actionText}
          </Link>
        </div>
      )}
    </div>
  );
}

export function QuickAction({
  to,
  label,
  icon,
  colorClass = 'metric-blue',
}: {
  to: string;
  label: string;
  icon?: React.ReactNode;
  colorClass?: string;
}) {
  return (
    <Link to={to} className="dash-quick-btn fade-in hover-raise">
      {icon && <span className={`dash-quick-icon ${colorClass}`}>{icon}</span>}
      <span className="dash-quick-label">{label}</span>
    </Link>
  );
}

export function PipelineVisual({
  metrics,
}: {
  metrics: {
    booked: number;
    approved: number;
    audio_upload: number;
    final_upload: number;
    qc_done: number;
  };
}) {
  const steps = [
    { label: 'Booked', value: metrics.booked, color: 'var(--status-booked-border)', bg: 'var(--status-booked-bg)', desc: 'Slots reserved' },
    { label: 'Approved', value: metrics.approved, color: 'var(--status-approved-border)', bg: 'var(--status-approved-bg)', desc: 'Ready to record' },
    { label: 'Audio Upload', value: metrics.audio_upload, color: 'var(--status-audio-upload-border)', bg: 'var(--status-audio-upload-bg)', desc: 'Audio submitted' },
    { label: 'Final Uploaded', value: metrics.final_upload, color: 'var(--status-final-upload-border)', bg: 'var(--status-final-upload-bg)', desc: 'Awaiting final' },
    { label: 'QC Done', value: metrics.qc_done, color: 'var(--status-qc-done-border)', bg: 'var(--status-qc-done-bg)', desc: 'Completed' },
  ];

  return (
    <section className="card fade-in dash-card dash-pipeline-card">
      <div className="dash-card-head">
        <h2 className="dash-card-title">Production Pipeline</h2>
        <Link to="/bookings" className="dash-card-link">
          View all &rarr;
        </Link>
      </div>

      <div className="dash-pipeline-steps">
        {steps.map((step, i) => (
          <React.Fragment key={step.label}>
            <div className="dash-pipeline-step">
              <div
                className="dash-pipeline-circle"
                style={{
                  background: step.bg,
                  borderColor: step.color,
                  color: step.color,
                }}
              >
                {step.value}
              </div>
              <strong className="dash-pipeline-name">{step.label}</strong>
              <span className="dash-pipeline-desc">{step.desc}</span>
            </div>
            {i < steps.length - 1 && (
              <div className="dash-pipeline-arrow" aria-hidden="true">
                &rarr;
              </div>
            )}
          </React.Fragment>
        ))}
      </div>
    </section>
  );
}

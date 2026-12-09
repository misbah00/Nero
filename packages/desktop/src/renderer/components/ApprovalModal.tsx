import React, { useEffect } from 'react';
import type { ApprovalRequest } from '@nero/core';

export function ApprovalModal(props: {
  request: ApprovalRequest;
  onResolve: (approved: boolean) => void;
}): React.ReactElement {
  useEffect(() => {
    const handler = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') props.onResolve(false);
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) props.onResolve(true);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [props]);

  const riskClass = props.request.risk === 'high' ? 'risk-high' : props.request.risk === 'medium' ? 'risk-medium' : 'risk-low';

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true">
      <div className="approval">
        <div className="approval-head">
          <span className="approval-icon">🔐</span>
          <div>
            <div className="approval-title">Approval required</div>
            <div className="approval-sub">
              {props.request.action} · <span className={riskClass}>{props.request.risk} risk</span>
            </div>
          </div>
        </div>
        <div className="approval-summary">{props.request.summary}</div>
        {props.request.detail ? <pre className="approval-detail">{props.request.detail}</pre> : null}
        <div className="approval-hint">
          Plan mode asks before every write or command. High-risk commands always ask.
        </div>
        <div className="approval-actions">
          <button className="button ghost" onClick={() => props.onResolve(false)}>
            Deny <kbd>esc</kbd>
          </button>
          <button className="button primary" onClick={() => props.onResolve(true)}>
            Allow once <kbd>⌘↵</kbd>
          </button>
        </div>
      </div>
    </div>
  );
}

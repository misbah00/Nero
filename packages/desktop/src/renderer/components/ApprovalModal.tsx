import React, { useEffect } from 'react';
import type { ApprovalRequest, ApprovalScope } from '@nero/core';

function diffLineClass(line: string): string {
  if (line.startsWith('+++') || line.startsWith('---')) return 'diff-meta';
  if (line.startsWith('@@')) return 'diff-hunk';
  if (line.startsWith('+')) return 'diff-add';
  if (line.startsWith('-')) return 'diff-del';
  return '';
}

export function ApprovalModal(props: {
  request: ApprovalRequest;
  onResolve: (approved: boolean, scope?: ApprovalScope) => void;
}): React.ReactElement {
  useEffect(() => {
    const handler = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') props.onResolve(false);
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) props.onResolve(true, 'once');
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [props]);

  const riskClass = props.request.risk === 'high' ? 'risk-high' : props.request.risk === 'medium' ? 'risk-medium' : 'risk-low';
  const canRemember = Boolean(props.request.key);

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
        {props.request.diff ? (
          <pre className="approval-diff">
            {props.request.diff.split('\n').map((line, index) => (
              <div key={index} className={`diff-line ${diffLineClass(line)}`}>
                {line || ' '}
              </div>
            ))}
          </pre>
        ) : props.request.detail ? (
          <pre className="approval-detail">{props.request.detail}</pre>
        ) : null}
        <div className="approval-hint">
          {canRemember
            ? 'Allow once, remember for this session, or always allow this exact action in this workspace.'
            : 'Plan mode asks before every write or command. High-risk commands always ask.'}
        </div>
        <div className="approval-actions approval-actions-rich">
          <button className="button ghost" onClick={() => props.onResolve(false)}>
            Deny <kbd>esc</kbd>
          </button>
          {canRemember ? (
            <>
              <button className="button ghost" onClick={() => props.onResolve(true, 'project')}>
                Always allow here
              </button>
              <button className="button ghost" onClick={() => props.onResolve(true, 'session')}>
                Allow for session
              </button>
            </>
          ) : null}
          <button className="button primary" onClick={() => props.onResolve(true, 'once')}>
            Allow once <kbd>⌘↵</kbd>
          </button>
        </div>
      </div>
    </div>
  );
}

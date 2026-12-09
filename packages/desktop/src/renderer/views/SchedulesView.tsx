import React, { useCallback, useEffect, useState } from 'react';
import type { Schedule } from '@nero/core';
import { humanizeCron } from '../utils/cron';

function when(iso?: string): string {
  if (!iso) return 'not scheduled';
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function SchedulesView({ onChanged }: { onChanged: () => void }): React.ReactElement {
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [request, setRequest] = useState('');
  const [creating, setCreating] = useState(false);
  const [explanation, setExplanation] = useState<string | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [result, setResult] = useState<{ name: string; text: string } | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const [raw, setRaw] = useState({
    name: '',
    cron: '0 8 * * *',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    prompt: '',
    channel: 'desktop',
  });

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setSchedules(await window.nero.schedules.list());
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function createFromText(): Promise<void> {
    if (!request.trim()) return;
    setCreating(true);
    setError(null);
    setExplanation(null);
    try {
      const created = await window.nero.schedules.createFromText(request.trim());
      setExplanation(created.explanation || `Created “${created.schedule.name}”.`);
      setRequest('');
      await load();
      onChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setCreating(false);
    }
  }

  async function createRaw(): Promise<void> {
    if (!raw.name.trim() || !raw.cron.trim() || !raw.prompt.trim()) return;
    setCreating(true);
    setError(null);
    try {
      await window.nero.schedules.create({
        name: raw.name.trim(),
        cron: raw.cron.trim(),
        prompt: raw.prompt.trim(),
        timezone: raw.timezone.trim() || 'UTC',
        channel: raw.channel,
        mode: 'plan',
      });
      setRaw({ ...raw, name: '', prompt: '' });
      await load();
      onChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setCreating(false);
    }
  }

  async function toggle(schedule: Schedule): Promise<void> {
    await window.nero.schedules.setEnabled(schedule.id, !schedule.enabled);
    await load();
  }

  async function remove(schedule: Schedule): Promise<void> {
    await window.nero.schedules.delete(schedule.id);
    await load();
    onChanged();
  }

  async function runNow(schedule: Schedule): Promise<void> {
    setRunningId(schedule.id);
    setError(null);
    try {
      const text = await window.nero.schedules.run(schedule.id);
      setResult({ name: schedule.name, text });
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setRunningId(null);
    }
  }

  return (
    <div className="panel-page">
      <header className="page-head">
        <div>
          <h1>Schedules</h1>
          <p>
            Recurring tasks run in fresh sessions while the desktop app is open. Describe what you want in natural language;
            Nero converts it to cron and delivers the result through notifications or a messaging channel.
          </p>
        </div>
      </header>

      {error ? <div className="alert error">{error}</div> : null}
      {explanation ? <div className="alert ok">{explanation}</div> : null}

      <section className="card">
        <div className="card-title">Describe a schedule</div>
        <div className="form-row">
          <input
            value={request}
            onChange={(event) => setRequest(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void createFromText();
            }}
            placeholder="Every weekday at 8:30 summarize my open TODOs and today's calendar"
          />
          <button className="button primary" onClick={() => void createFromText()} disabled={creating || !request.trim()}>
            {creating ? 'Creating…' : 'Create'}
          </button>
          <button className="button ghost" onClick={() => setAdvanced((value) => !value)}>
            {advanced ? 'Hide cron' : 'Use cron'}
          </button>
        </div>

        {advanced ? (
          <div className="advanced-form">
            <div className="form-grid">
              <label>
                Name
                <input value={raw.name} onChange={(event) => setRaw({ ...raw, name: event.target.value })} placeholder="Morning briefing" />
              </label>
              <label>
                Cron
                <input value={raw.cron} onChange={(event) => setRaw({ ...raw, cron: event.target.value })} placeholder="0 8 * * 1-5" />
              </label>
              <label>
                Timezone
                <input value={raw.timezone} onChange={(event) => setRaw({ ...raw, timezone: event.target.value })} />
              </label>
              <label>
                Delivery
                <select value={raw.channel} onChange={(event) => setRaw({ ...raw, channel: event.target.value })}>
                  <option value="desktop">Desktop notification</option>
                  <option value="telegram">Telegram</option>
                  <option value="discord">Discord</option>
                  <option value="log">Log only</option>
                </select>
              </label>
            </div>
            <label className="stack">
              Prompt (self-contained; the job starts a fresh session)
              <textarea
                className="input-area"
                rows={3}
                value={raw.prompt}
                onChange={(event) => setRaw({ ...raw, prompt: event.target.value })}
              />
            </label>
            <div className="form-row end">
              <button className="button primary" onClick={() => void createRaw()} disabled={creating}>
                Add cron schedule
              </button>
            </div>
          </div>
        ) : null}
      </section>

      <section className="card">
        <div className="card-title">
          Scheduled tasks <span className="count">{schedules.length}</span>
        </div>
        {schedules.length === 0 && !loading ? (
          <div className="empty-note">No schedules yet.</div>
        ) : (
          <ul className="list">
            {schedules.map((schedule) => (
              <li key={schedule.id} className="schedule-item">
                <div className="schedule-head">
                  <div className="schedule-name">
                    <span className={`status-dot ${schedule.enabled ? 'on' : 'off'}`} />
                    {schedule.name}
                  </div>
                  <div className="schedule-actions">
                    <button className="button small" onClick={() => void runNow(schedule)} disabled={runningId !== null}>
                      {runningId === schedule.id ? 'Running…' : 'Run now'}
                    </button>
                    <button className="button small ghost" onClick={() => void toggle(schedule)}>
                      {schedule.enabled ? 'Pause' : 'Enable'}
                    </button>
                    <button className="icon-button danger" title="Delete schedule" onClick={() => void remove(schedule)}>
                      ×
                    </button>
                  </div>
                </div>
                <div className="schedule-meta">
                  <span>{humanizeCron(schedule.cron)}</span>
                  <code>{schedule.cron}</code>
                  <span>{schedule.timezone}</span>
                  <span>→ {schedule.channel}{schedule.target ? `:${schedule.target}` : ''}</span>
                  <span>mode {schedule.mode}</span>
                </div>
                <div className="schedule-meta">
                  <span>next: {when(schedule.nextRun)}</span>
                  {schedule.lastRun ? (
                    <span>
                      last: {when(schedule.lastRun)}{' '}
                      <span className={schedule.lastStatus === 'error' ? 'text-red' : 'text-green'}>{schedule.lastStatus}</span>
                    </span>
                  ) : null}
                </div>
                <details className="schedule-prompt">
                  <summary>Prompt</summary>
                  <pre>{schedule.prompt}</pre>
                </details>
              </li>
            ))}
          </ul>
        )}
      </section>

      {result ? (
        <div className="modal-overlay" onClick={() => setResult(null)}>
          <div className="modal-card" onClick={(event) => event.stopPropagation()}>
            <div className="detail-head">
              <div className="card-title">{result.name} — run result</div>
              <button className="icon-button" onClick={() => setResult(null)}>
                ×
              </button>
            </div>
            <pre className="run-result">{result.text || '(empty result)'}</pre>
          </div>
        </div>
      ) : null}
    </div>
  );
}

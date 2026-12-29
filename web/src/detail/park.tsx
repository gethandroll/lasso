import { useState } from 'preact/hooks';
import type { Parked } from '../../../src/shared/records';
import { client } from '../client';
import { Sheet } from '../ui/index';

/** 8am on `date` (YYYY-MM-DD) in the phone's time zone, as an ISO time. */
const morningOf = (date: string) => new Date(`${date}T08:00`).toISOString();

/** "Park": nothing is required. Optionally, when the plan comes back (a trigger in words, or a date) and why. */
export function ParkSheet(props: { plan: string; parked?: Parked; onParked: () => void; onClose: () => void }) {
  const [when, setWhen] = useState(props.parked?.when ?? '');
  const [date, setDate] = useState(props.parked?.until ? new Date(props.parked.until).toLocaleDateString('en-CA') : '');
  const [reason, setReason] = useState(props.parked?.reason ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const park = async (event: Event) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await client.park(props.plan, {
        ...(reason.trim() ? { reason: reason.trim() } : {}),
        ...(date ? { until: morningOf(date) } : {}),
        ...(!date && when.trim() ? { when: when.trim() } : {}),
      });
      props.onParked();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setBusy(false);
    }
  };

  return (
    <Sheet title={props.parked ? 'Park again' : 'Park plan'} form onClose={props.onClose}>
      <form onSubmit={park}>
        <p class="note">Every field is optional.</p>
        <label>
          Back when
          <input
            value={when}
            maxLength={300}
            placeholder="after launch"
            disabled={date !== ''}
            onInput={(event) => setWhen(event.currentTarget.value)}
            autoFocus
          />
        </label>
        <label>
          Or back on a date
          <input type="date" value={date} onInput={(event) => setDate(event.currentTarget.value)} />
        </label>
        <label>
          Why
          <input value={reason} maxLength={300} placeholder="Agreed, but not now" onInput={(event) => setReason(event.currentTarget.value)} />
        </label>
        {error && <p class="error">Could not park the plan: {error}</p>}
        <div class="foot">
          <button type="submit" class="primary" disabled={busy}>
            Park
          </button>
        </div>
      </form>
    </Sheet>
  );
}

import type { Logger } from 'pino';
import type { ClientAccountService } from './client-account.service.js';

const SWEEP_INTERVAL_MS = 60 * 60 * 1000;
const FIRST_SWEEP_DELAY_MS = 2 * 60 * 1000;

/**
 * "موعد التسديد" reminders. A due date passing is not a domain event, so —
 * like `VaccinationDueNotifier` — this sweeps hourly and asks
 * {@link ClientAccountService.publishDueCharges} to announce the charges due
 * today (business time zone). Exactly once per charge and recipient: the
 * notification source key is `client.account.charge.due:<entryId>`, and the
 * sweep query already skips charges that carry one.
 *
 * Started only by `server.ts`; tests call `publishDueCharges` with a fixed clock.
 */
export class ClientAccountDueNotifier {
  private readonly log: Logger;
  private timer: NodeJS.Timeout | null = null;
  private firstRun: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly accounts: ClientAccountService,
    logger: Logger,
  ) {
    this.log = logger.child({ component: 'client-account-due-notifier' });
  }

  start(): void {
    if (this.timer) return;
    const run = (): void => {
      void this.runOnce().catch((err: unknown) =>
        this.log.error({ err }, 'client account due sweep failed'),
      );
    };
    this.firstRun = setTimeout(run, FIRST_SWEEP_DELAY_MS);
    this.firstRun.unref();
    this.timer = setInterval(run, SWEEP_INTERVAL_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.firstRun) clearTimeout(this.firstRun);
    if (this.timer) clearInterval(this.timer);
    this.firstRun = null;
    this.timer = null;
  }

  async runOnce(now: Date = new Date()): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      const n = await this.accounts.publishDueCharges(now);
      this.log.info({ due: n }, 'client account due sweep complete');
      return n;
    } finally {
      this.running = false;
    }
  }
}

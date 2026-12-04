import type { DatabaseConnection } from '../database/index.ts';
import { RetrievalJobRepository } from '../repositories/retrievalJobRepository.ts';
import { ParticipantRetrievalService } from '../services/telegram/participantRetrievalService.ts';
import { logStructured } from '../utils/logger.ts';

export class RetrievalWorker {
  private readonly conn: DatabaseConnection;
  private readonly retrievalService: ParticipantRetrievalService;
  private timer: NodeJS.Timeout | null = null;
  private isTicking = false;
  private shuttingDown = false;

  constructor(
    conn: DatabaseConnection,
    retrievalService?: ParticipantRetrievalService,
  ) {
    this.conn = conn;
    this.retrievalService =
      retrievalService ?? new ParticipantRetrievalService(conn);
  }

  start(pollIntervalMs = 1500): void {
    if (this.timer) return;
    void this.recoverInterruptedJobs().catch((err) => {
      logStructured('error', 'retrieval_worker_recovery_error', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
    this.timer = setInterval(() => {
      void this.tick();
    }, pollIntervalMs);
    logStructured('info', 'retrieval_worker_started', { pollIntervalMs });
  }

  async stop(): Promise<void> {
    this.shuttingDown = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    const deadline = Date.now() + 5000;
    while (this.isTicking && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }
    logStructured('info', 'retrieval_worker_stopped');
  }

  async recoverInterruptedJobs(): Promise<number> {
    return new RetrievalJobRepository(this.conn).recoverInterruptedJobs();
  }

  async processSingleJob(jobId: string, maxPagesPerStep = 5) {
    return this.retrievalService.processJobStep(jobId, { maxPagesPerStep });
  }

  async tick(): Promise<void> {
    if (this.isTicking || this.shuttingDown) return;
    this.isTicking = true;
    try {
      const dueJobs = await new RetrievalJobRepository(this.conn).listDueJobs(
        Date.now(),
        2,
      );
      for (const job of dueJobs) {
        if (this.shuttingDown) break;
        await this.retrievalService.processJobStep(job.id, {
          maxPagesPerStep: 3,
        });
      }
    } catch (err) {
      logStructured('error', 'retrieval_worker_tick_error', {
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.isTicking = false;
    }
  }
}

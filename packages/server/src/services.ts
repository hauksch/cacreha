import type { OcrProvider, TranscribeClient } from "@cch/agent";
import { AuthService } from "./auth.ts";
import { isFreshDatabase } from "./bootstrap.ts";
import { ClientService } from "./client-service.ts";
import type { ServerConfig } from "./config.ts";
import { ConfigService } from "./config-service.ts";
import { Db } from "./db.ts";
import { ExportService } from "./export-service.ts";
import { ItemService } from "./item-service.ts";
import { ServerOcrProvider } from "./ocr/provider.ts";
import { QueueService } from "./queue.ts";
import { ReportingService } from "./reporting-service.ts";
import { RetentionService } from "./retention-service.ts";
import type {
  Broadcaster,
  DemoAwareExecutor,
  DemoScriptEntry,
  RunExecutor,
  RunServiceOptions,
} from "./run-service.ts";
import { RunService } from "./run-service.ts";
import { FileStore } from "./storage.ts";
import { createTranscriptionClient } from "./transcription/client.ts";
import { WsHub } from "./ws.ts";

export interface AppServices {
  db: Db;
  auth: AuthService;
  items: ItemService;
  runs: RunService;
  queue: QueueService;
  export: ExportService;
  ws: WsHub;
  configService: ConfigService;
  store: FileStore;
  clients: ClientService;
  reporting: ReportingService;
  retention: RetentionService;
  ocr: OcrProvider | undefined;
  /** Present only in demo mode; enables the demo-info route and banner. */
  demoInfo?: { accounts: Array<{ name: string; role: string; password: string }> };
}

export interface CreateAppServicesOptions {
  /** Production executor (real LLM). Required unless demo covers every run. */
  runExecutor: RunExecutor;
  /** Demo mode: scripted executors + no OCR provider. */
  demo?: boolean;
  demoExecutor?: DemoAwareExecutor;
  demoScripts?: Record<string, DemoScriptEntry>;
  demoAutoAnswerMs?: number;
  demoInfo?: AppServices["demoInfo"];
  /** Broadcaster override (tests); defaults to the WsHub. */
  broadcaster?: Broadcaster;
  /** Transcription client override (tests); defaults to the config-driven HTTP client. */
  transcription?: TranscribeClient;
}

export interface AppBootstrap {
  services: AppServices;
  db: Db;
  store: FileStore;
  runs: RunService;
  queue: QueueService;
  /** True when the database had no users/config/items at construction time. */
  freshDatabase: boolean;
}

/**
 * Single construction point for the service graph — used by the production
 * entrypoint, the demo entrypoint and tests alike.
 */
export async function createAppServices(
  config: ServerConfig,
  opts: CreateAppServicesOptions,
): Promise<AppBootstrap> {
  const db = new Db(config.dataDir, {
    driver: config.dbDriver,
    databaseUrl: config.databaseUrl,
  });
  await db.ready();
  // Detected before ConfigService construction (it seeds event_codes into the
  // config table) — this is what gates the first-boot bootstrap file.
  const freshDatabase = await isFreshDatabase(db);
  const store = new FileStore(config.dataDir, db);
  const configService = new ConfigService(db);
  await configService.init();
  const auth = new AuthService(db);
  await auth.init();
  const items = new ItemService(db, store);
  const ws = new WsHub();
  const clients = new ClientService(db);
  const reporting = new ReportingService(db);
  const retention = new RetentionService(db, store, items);

  const broadcaster: Broadcaster =
    opts.broadcaster ?? ((itemId, envelope) => ws.broadcast(itemId, envelope));
  // OCR is available everywhere — including demo mode, where the scan
  // scenario exercises the real OCR path.
  const ocr: OcrProvider = new ServerOcrProvider({
    db,
    dataDir: config.dataDir,
    langs: config.ocrLangs,
    concurrency: config.ocrConcurrency,
  });

  const transcription: TranscribeClient =
    opts.transcription ??
    createTranscriptionClient({
      getSettings: async () => await configService.getTranscription(),
    });

  const runs = new RunService(db, items, configService, broadcaster, opts.runExecutor, {
    ocr,
    transcription,
    demoExecutor: opts.demoExecutor,
    demoScripts: opts.demoScripts,
    demoAutoAnswerMs: opts.demoAutoAnswerMs,
    // Demo runs are scripted (no token cost) — the budget guard is prod-only.
    maxConcurrentRuns: config.demo ? undefined : config.maxConcurrentRuns,
  });
  const queue = new QueueService(db, items, runs, config.maxConcurrentRuns);
  const exporter = new ExportService(db, items, configService);

  const services: AppServices = {
    db,
    auth,
    items,
    runs,
    queue,
    export: exporter,
    ws,
    configService,
    store,
    clients,
    reporting,
    retention,
    ocr,
    demoInfo: opts.demoInfo,
  };

  return { services, db, store, runs, queue, freshDatabase };
}

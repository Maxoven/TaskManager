require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

function required(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Не задано ${name} в .env`);
  return v;
}

module.exports = {
  port: num(process.env.PORT, 3200),
  publicUrl: process.env.PUBLIC_URL || 'https://ai.ecoestate.tv',
  sessionSecret: required('SESSION_SECRET'),
  taskmanagerApi: process.env.TASKMANAGER_API || 'http://127.0.0.1:3001/api',
  // OAuth-клиент Google (тип «Desktop app») для Gmail, Календаря и Диска. Пока не задан — эти сервисы показаны как «скоро».
  google: { clientId: process.env.GOOGLE_OAUTH_CLIENT_ID || '', clientSecret: process.env.GOOGLE_OAUTH_CLIENT_SECRET || '' },
  maxUploadMb: num(process.env.MAX_UPLOAD_MB, 100),
  taskmanagerEnvFile: process.env.TASKMANAGER_ENV || '/var/www/taskmanager/backend/.env',
  taskmanagerUrl: process.env.TASKMANAGER_URL || 'https://taskmanager.ecoestate.tv',

  // Прокси моделей: слушает адрес сервера в сети aiportal — его видят только среды
  llm: {
    host: process.env.LLM_HOST || '172.30.0.1',
    port: num(process.env.LLM_PORT, 3210),
    providers: {
      deepseek: { base: 'https://api.deepseek.com', key: process.env.DEEPSEEK_API_KEY, models: ['deepseek-flash'] },
      // Z.ai: подписка GLM Coding Plan работает только через свой адрес (…/api/coding/…) и со своим ключом
      // (кабинет Z.ai → API Keys → Personal Coding Plan); обычный ключ и обычный адрес списывают с баланса.
      // Ключ подписки нельзя проверять своим запросом (curl, скрипт) — по правилам Z.ai он только для OpenCode и других названных у них программ.
      // aliases: прежнее имя модели — так её называют разговоры и рабочие места, начатые до замены.
      zai: {
        base: process.env.ZAI_BASE || 'https://api.z.ai/api/coding/paas/v4', key: process.env.ZAI_API_KEY,
        models: ['glm-5.4'], aliases: { 'glm-5.3': 'glm-5.4' }
      },
      // GigaChat (Сбер): ключ авторизации из личного кабинета; формат переводит gigachat.js
      giga: {
        adapter: 'gigachat', base: 'https://api.giga.chat/v1', oauth: 'https://ngw.devices.sberbank.ru:9443/api/v2/oauth',
        key: process.env.GIGACHAT_AUTH_KEY, scope: process.env.GIGACHAT_SCOPE || 'GIGACHAT_API_PERS', models: ['GigaChat-3-Ultra']
      }
    },
    usageLog: process.env.USAGE_LOG || require('path').join(__dirname, '..', 'data', 'usage.jsonl')
  },

  // Картинки (imagesMcp.js): рисует OpenAI. Нет ключа — помощник инструментов рисования не видит
  images: {
    base: process.env.OPENAI_BASE || 'https://api.openai.com/v1', key: process.env.OPENAI_API_KEY || '',
    perUserDay: num(process.env.IMAGES_PER_DAY, 50) // картинок на человека за сутки: каждая стоит денег
  },

  // Выход сред в интернет: зарубежные сайты — через туннель ssh на свой сервер за границей (EGRESS_SSH=user@host).
  // Не задан — все сайты открываются напрямую с этого сервера.
  egress: {
    sshTarget: process.env.EGRESS_SSH || '',
    sshKey: process.env.EGRESS_SSH_KEY || require('path').join(require('os').homedir(), '.ssh', 'aiportal_tunnel'),
    socksPort: num(process.env.EGRESS_SOCKS_PORT, 1081),
    // Всегда через туннель и по имени (внутри России у них свои, замедленные адреса) / всегда напрямую
    // Google тоже: вход и MCP-серверы Gmail, Календаря и Диска (из России адреса Google частью замедлены или закрыты)
    // OpenAI: из России не отвечает, туда ходит сам шлюз (imagesMcp.js)
    forceTunnel: (process.env.EGRESS_FORCE_TUNNEL || 'youtube.com,youtu.be,googlevideo.com,ytimg.com,ggpht.com,youtube-nocookie.com,' +
      'google.com,googleapis.com,gstatic.com,googleusercontent.com,gmail.com,openai.com').split(',').map(s => s.trim()).filter(Boolean),
    forceDirect: (process.env.EGRESS_FORCE_DIRECT || '').split(',').map(s => s.trim()).filter(Boolean)
  },

  // Сторож памяти сред (memwatch.js): доли от потолка памяти среды
  memwatch: {
    intervalMs: num(process.env.MEMWATCH_INTERVAL_MS, 10000),
    trimAt: num(process.env.MEMWATCH_TRIM_AT, 0.80),      // закрыть фоновые вкладки браузера
    restartAt: num(process.env.MEMWATCH_RESTART_AT, 0.92), // перезапустить браузер
    keepUnderPressure: 2,                                   // сколько недавних вкладок оставить при нехватке памяти
    maxTabs: num(process.env.MEMWATCH_MAX_TABS, 6),        // больше вкладок не держим и без нехватки
    cooldownMs: 30000
  },

  // Сайты, которые помощник может править и выкладывать (sitesMcp.js). По умолчанию навык выключен у всех;
  // включает и выключает его только администратор командой на сервере: node bin/sites.js (см. README).
  //   pages   — готовые страницы: папка целиком отдаётся посетителям
  //   program — программа сайта в своём изолированном контейнере: после выкладки перезапускается и проверяется
  //   keep    — «живые» папки (данные, загрузки посетителей): их не копируем, не выкладываем и не откатываем
  //   access  — каким разрешением открывается (программа ecosana.club — тем же, что и её страницы)
  sites: {
    dataDir: process.env.SITES_DATA || require('path').join(__dirname, '..', 'data', 'sites'),
    list: process.env.SITES_CONFIG ? JSON.parse(require('fs').readFileSync(process.env.SITES_CONFIG, 'utf8')) : [
      { id: 'vakulenko.club', url: 'https://vakulenko.club', dir: '/var/www/vakulenko.club', pages: true },
      { id: 'ecosana.club', url: 'https://ecosana.club', dir: '/var/www/ecosanaclub', pages: true },
      {
        id: 'ecosana.club-program', access: 'ecosana.club', url: 'https://ecosana.club/api/posts', dir: '/var/www/ecosanaclub-api',
        keep: ['data', 'uploads'], program: { container: 'esc-api', health: 'http://127.0.0.1:3002/api/posts' }
      }
    ]
  },

  // «Агенты»: работа помощника по расписанию (agents.js, agentsRunner.js). Данные — в data/agents
  // (deploy.sh выкладывает с --exclude data, поэтому они переживают выкладку).
  agents: {
    enabled: process.env.AGENTS !== 'off', // аварийный выключатель: API работает, такт ничего не забирает и не запускает
    dir: process.env.AGENTS_DIR || require('path').join(__dirname, '..', 'data', 'agents'),
    models: (process.env.AGENTS_MODELS || 'deepseek,glm').split(',').map(s => s.trim()).filter(Boolean), // GigaChat — только если включить
    tickMs: 30000, runTimeoutMin: 20, waitMaxMin: 120, catchUpMin: 120, catchUpHoursMin: 30,
    maxPerUser: 5, hoursPerUser: 1, manualCooldownMin: 5, maxRunsPerUserDay: 30,
    keepRuns: 50, sessionKeepDays: 7, failPause: 3, prevReports: 5, prevReportsChars: 4000
  },

  sandbox: {
    uid: num(process.env.SANDBOX_UID, 2000), // пользователь «user» внутри среды
    image: process.env.SANDBOX_IMAGE || 'aiportal-sandbox:latest',
    network: 'aiportal',
    runtime: process.env.SANDBOX_RUNTIME || 'runsc',
    dataDir: '/srv/aiportal',
    // Встроенный DNS Docker в gVisor не работает — средам подкладываем свой resolv.conf (его пишет deploy.sh)
    resolvConf: process.env.SANDBOX_RESOLV_CONF || require('path').join(__dirname, '..', 'data', 'resolv.conf'),
    volumeHelper: '/usr/local/sbin/aiportal-volume',
    diskGb: num(process.env.SANDBOX_DISK_GB, 5),
    // Память: первые bigSlots одновременно работающих сред получают memoryMb, следующие — memorySmallMb
    memoryMb: num(process.env.SANDBOX_MEMORY_MB, 2048),
    memorySmallMb: num(process.env.SANDBOX_MEMORY_SMALL_MB, 1536),
    bigSlots: num(process.env.SANDBOX_BIG_SLOTS, 2),
    swapMb: num(process.env.SANDBOX_SWAP_MB, 1536),
    cpus: num(process.env.SANDBOX_CPUS, 2.5), // потолок на одну среду; на сервере 3 ядра, остальное — шлюзу и сайтам
    maxActive: num(process.env.MAX_ACTIVE, 3),
    idleMinutes: num(process.env.IDLE_MINUTES, 30),
    screen: process.env.SANDBOX_SCREEN || '1280x800'
  }
};

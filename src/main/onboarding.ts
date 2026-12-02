/**
 * 首次启动引导 + 协议同意（R3 · G-4）。
 *
 * ## 上游参考
 * NapCatQQ-Desktop 的 exe 里有：
 * - `[EXE:DesktopAgreementsPayload{consent_required, documents, accepted_at}]`
 * - `[EXE:DesktopOnboardingState ... completedStepIds]`
 * - `[EXE:reopen_desktop_onboarding, complete_desktop_onboarding, skip_d...]`
 *
 * 我们按同样的形状做，但**步骤内容按本产品实际能力走**，
 * 不是照抄上游的步骤名。
 *
 * ## 两个东西的区别
 * - **协议同意**（agreements）：一次性的法律确认。记录 `accepted_at` 与**协议版本**。
 *   协议内容变了（版本号变了）→ 需要重新同意。
 * - **首次启动引导**（onboarding）：可跳过的使用引导。记录 `completedStepIds`。
 *   随时可以从设置页重新打开。
 *
 * ## 为什么步骤完成状态要主进程算
 * 步骤是否完成取决于 QQ 运行时装没装、实例有没有、选号了没有 ——
 * 这些数据都在主进程。渲染层只负责显示。
 *
 * ## 存储
 * `<userData>/onboarding.json`：
 * ```json
 * {
 *   "agreement": { "version": "2026-12-03", "acceptedAt": 1730000000000 },
 *   "onboarding": { "completedStepIds": ["qq", "runtime"], "skipped": false }
 * }
 * ```
 */
import fs from 'node:fs';
import path from 'node:path';
import { listBots } from './bots';
import { components } from './components';
import { listAppFrameworkInstances } from './app-framework-instances';
import { logInfo } from './log-tail';

/** 协议版本。内容变了就改这个号 → 会触发重新同意。 */
export const AGREEMENT_VERSION = '2026-12-03';

const STATE_FILE = 'onboarding.json';

/** 一份协议文档。 */
export interface AgreementDocument {
  id: string;
  title: string;
  /** 正文（纯文本，支持 \n 换行） */
  body: string;
}

/** 协议文档内容。
 *
 * 写的是**真实**的东西，不是占位符：
 * - 本项目是 GPL-3.0
 * - 下游协议端（NapCatQQ / SnowCat / SnowLuma）是禁商用授权，
 *   本应用只把它们下载到用户自己的机器，不打包进安装包
 */
export const AGREEMENT_DOCUMENTS: AgreementDocument[] = [
  {
    id: 'license',
    title: '许可与免责',
    body: [
      'SnowCatQQ Desktop 是一个桌面控制台（外壳）：负责多实例管理、自动发现、运行时选号、',
      '动态端口、内嵌完整 WebUI、托盘常驻。QQ 机器人内核能力一律交给内核自己的 WebUI。',
      '',
      '· 本项目采用 GPL-3.0 许可（见项目 LICENSE 文件）。',
      '· 本应用**不包含** QQ / NapCat / SnowCat / SnowLuma 的任何运行时产物（约 1.19 GB）。',
      '  这些由你自行部署到本机，或使用「组件」页提供的官方来源下载。',
      '· 本应用对第三方组件的兼容性、可用性与安全性不做担保；',
      '  因自行部署的第三方组件导致的问题，需回到对应项目寻求支持。',
      '· 在法律允许的最大范围内，作者不对使用本应用造成的任何直接或间接损失承担责任。'
    ].join('\n')
  },
  {
    id: 'downstream',
    title: '下游协议端授权',
    body: [
      'NapCatQQ / SnowCat / SnowLuma 采用各自的「Limited Redistribution License」或类似条款，',
      '**禁止商用**。',
      '',
      '· 本应用只做一件事：把它们的官方成品**下载到你自己��机器上**，由你自行部署与使用。',
      '· 本应用**不**把任何协议端产物打进安装包或发布包，也不在发布时附带其二进制。',
      '· 你将协议端用于商业场景前，请自行确认对应项目的授权条款。'
    ].join('\n')
  }
];

/** 引导步骤的 id。 */
export type OnboardingStepId = 'qq' | 'runtime' | 'instance' | 'select' | 'framework';

/** 引导步骤定义（静态部分）。 */
export interface OnboardingStepDef {
  id: OnboardingStepId;
  title: string;
  desc: string;
  /** 是否必需（可选步骤可跳过而不阻塞） */
  required: boolean;
  /** 完成后建议去哪个页面 */
  route?: string;
}

/**
 * 引导步骤。
 *
 * 按本产品**实际**的使用顺序：先装 QQ → 再装运行端 → 加实例 → 启动并选号 → 对接框架。
 * 最后一步「对接框架」是可选的 —— 不是每个部署都需要应用端框架。
 */
export const ONBOARDING_STEPS: OnboardingStepDef[] = [
  {
    id: 'qq',
    title: '安装 QQ 运行时',
    desc: 'QQ 本体不是本应用的一部分，需要先装到机器上（或用便携包）。',
    required: true,
    route: 'components'
  },
  {
    id: 'runtime',
    title: '安装运行端',
    desc: 'SnowCat 为推荐默认；NapCat 标准端与 SnowLuma 高级 Hook 端作为兼容选项。',
    required: true,
    route: 'components'
  },
  {
    id: 'instance',
    title: '添加实例',
    desc: '一个实例 = 一份独立的运行端与端口。可以先加一个跑通。',
    required: true,
    route: 'bots'
  },
  {
    id: 'select',
    title: '启动并选号',
    desc: '启动实例后用快速登录列表或扫码选定 QQ 账号。进程活着不代表账号在线。',
    required: true,
    route: 'bots'
  },
  {
    id: 'framework',
    title: '对接应用端框架（可选）',
    desc: '让 NoneBot2 / AstrBot 之类框架通过 OneBot 接入机器人。可不做。',
    required: false,
    route: 'settings'
  }
];

/** 持久化状态。 */
export interface OnboardingState {
  agreement: {
    version: string;
    /** 同意时间戳（毫秒）；undefined = 未同意 */
    acceptedAt?: number;
  };
  onboarding: {
    completedStepIds: OnboardingStepId[];
    /** 用户主动跳过引导 */
    skipped: boolean;
    /** 上次打开引导的时间 */
    lastOpenedAt?: number;
  };
}

export function defaultOnboardingState(): OnboardingState {
  return {
    agreement: { version: AGREEMENT_VERSION },
    onboarding: { completedStepIds: [], skipped: false }
  };
}

/** 对外暴露的引导状态（含每步的完成判定）。 */
export interface OnboardingSnapshot {
  /** 是否需要用户同意协议（未同意，或协议版本变了） */
  consentRequired: boolean;
  agreement: OnboardingState['agreement'];
  documents: AgreementDocument[];
  steps: Array<OnboardingStepDef & { done: boolean }>;
  /** 已完成步骤数 / 总数 */
  completed: number;
  total: number;
  /** 引导是否已跳过 */
  skipped: boolean;
}

/** 存储。 */
export class OnboardingStore {
  private userDataDir: string;
  private state: OnboardingState;

  constructor(userDataDir: string) {
    this.userDataDir = userDataDir;
    this.state = this.load();
  }

  private get file(): string {
    return path.join(this.userDataDir, STATE_FILE);
  }

  /**
   * 绑定真实的用户数据目录并重新读入状态。
   *
   * 全局单例构造时 userDataDir 是空的（那时的 load 会读不到文件，
   * 用默认值兜底），所以必须在 app ready 后显式 init 一次。
   */
  init(userDataDir: string): void {
    this.userDataDir = userDataDir;
    this.state = this.load();
  }

  private load(): OnboardingState {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8').replace(/^\uFEFF/, '')) as Partial<OnboardingState>;
      const d = defaultOnboardingState();
      return {
        agreement: {
          version: typeof raw.agreement?.version === 'string' ? raw.agreement.version : d.agreement.version,
          acceptedAt: typeof raw.agreement?.acceptedAt === 'number' ? raw.agreement.acceptedAt : undefined
        },
        onboarding: {
          completedStepIds: Array.isArray(raw.onboarding?.completedStepIds)
            ? (raw.onboarding.completedStepIds.filter((x) =>
                ONBOARDING_STEPS.some((s) => s.id === x)
              ) as OnboardingStepId[])
            : [],
          skipped: Boolean(raw.onboarding?.skipped),
          lastOpenedAt: typeof raw.onboarding?.lastOpenedAt === 'number' ? raw.onboarding.lastOpenedAt : undefined
        }
      };
    } catch {
      return defaultOnboardingState();
    }
  }

  private persist(): void {
    try {
      fs.mkdirSync(this.userDataDir, { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.state, null, 2), 'utf8');
    } catch {
      /* 存不了不影响使用 */
    }
  }

  get(): OnboardingState {
    return JSON.parse(JSON.stringify(this.state)) as OnboardingState;
  }

  /**
   * 是否需要用户同意协议。
   *
   * 协议版本变了也要重新同意 —— 用户同意的是**当时那一版**的内容。
   */
  consentRequired(): boolean {
    return this.state.agreement.version !== AGREEMENT_VERSION || !this.state.agreement.acceptedAt;
  }

  /** 记录同意。 */
  accept(): void {
    this.state.agreement = { version: AGREEMENT_VERSION, acceptedAt: Date.now() };
    this.persist();
    logInfo('用户已同意协议');
  }

  /** 撤回同意（设置页可用来重新走一遍）。 */
  revoke(): void {
    this.state.agreement = { version: AGREEMENT_VERSION, acceptedAt: undefined };
    this.persist();
  }

  /** 标记一步完成。 */
  completeStep(id: OnboardingStepId): void {
    if (!this.state.onboarding.completedStepIds.includes(id)) {
      this.state.onboarding.completedStepIds.push(id);
      this.persist();
    }
  }

  /** 取消完成标记（步骤状态变了，允许重算）。 */
  uncompleteStep(id: OnboardingStepId): void {
    const i = this.state.onboarding.completedStepIds.indexOf(id);
    if (i >= 0) {
      this.state.onboarding.completedStepIds.splice(i, 1);
      this.persist();
    }
  }

  /** 标记引导已打开。 */
  markOpened(): void {
    this.state.onboarding.lastOpenedAt = Date.now();
    this.persist();
  }

  /** 跳过引导。 */
  skip(): void {
    this.state.onboarding.skipped = true;
    this.persist();
  }

  /** 恢复引导（设置页「重新打开引导」）。 */
  reopen(): void {
    this.state.onboarding.skipped = false;
    this.markOpened();
  }
}

/**
 * 判定每一步是否完成（纯函数，可单测）。
 *
 * @param steps 步骤定义
 * @param facts 实际状态
 * @returns 每步的 id → 是否完成
 */
export function evaluateSteps(
  steps: OnboardingStepDef[],
  facts: {
    /** 组件安装情况（按名称匹配） */
    components: Array<{ name: string; installed: boolean }>;
    /** 实例数量 */
    botCount: number;
    /** 是否已有选号的实例 */
    hasSelectedAccount: boolean;
    /** 框架对接实例数量 */
    frameworkCount: number;
  }
): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  const comp = (name: string): boolean => facts.components.find((c) => c.name.includes(name))?.installed === true;
  const qqReady = comp('QQ');
  const runtimeReady = comp('SnowCat') || comp('NapCat') || comp('SnowLuma');
  for (const step of steps) {
    switch (step.id) {
      case 'qq':
        out[step.id] = qqReady;
        break;
      case 'runtime':
        out[step.id] = runtimeReady;
        break;
      case 'instance':
        out[step.id] = facts.botCount > 0;
        break;
      case 'select':
        out[step.id] = facts.hasSelectedAccount;
        break;
      case 'framework':
        out[step.id] = facts.frameworkCount > 0;
        break;
      default:
        out[step.id] = false;
    }
  }
  return out;
}

/** 全局单例（在 init 时绑定 userData）。 */
export const onboardingStore = new OnboardingStore('');

/** 收集实际状态并算出引导快照。 */
export function onboardingSnapshot(): OnboardingSnapshot {
  const bots = listBots();
  const comps = components();
  const frameworks = listAppFrameworkInstances();
  const done = evaluateSteps(ONBOARDING_STEPS, {
    components: comps.map((c) => ({ name: c.name, installed: c.installed })),
    botCount: bots.length,
    hasSelectedAccount: bots.some((b) => Boolean(b.uin)),
    frameworkCount: frameworks.length
  });
  const state = onboardingStore.get();
  // 已完成集合 = 用户手动标记的 ∩ 实际达成的（外加实际达成的）
  const steps = ONBOARDING_STEPS.map((s) => ({
    ...s,
    done: done[s.id] === true || state.onboarding.completedStepIds.includes(s.id)
  }));
  return {
    consentRequired: onboardingStore.consentRequired(),
    agreement: state.agreement,
    documents: AGREEMENT_DOCUMENTS,
    steps,
    completed: steps.filter((s) => s.done).length,
    total: steps.length,
    skipped: state.onboarding.skipped
  };
}

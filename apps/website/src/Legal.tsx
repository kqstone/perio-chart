const ISSUES_URL = 'https://github.com/kqstone/perio-chart/issues';

type Section = { title: string; body: string[] };
type LegalDoc = { title: string; updated: string; intro: string; sections: Section[] };

const TERMS_ZH: LegalDoc = {
  title: '用户协议',
  updated: '更新日期：2026-12-19',
  intro:
    'PerioChart（以下简称“本工具”）是牙周检查数据的记录与统计工具。注册或使用本工具，即表示你已阅读并同意本协议与《隐私政策》。',
  sections: [
    {
      title: '一、工具性质',
      body: [
        '本工具用于记录牙周检查数据（探诊深度、退缩、探诊出血、菌斑、松动度、根分叉等），并对已录入数据做统计汇总和历次对比。',
        '本工具不是医疗器械，不提供诊断、治疗或其他医疗服务。页面中的统计数值，以及基于 Lang & Tonetti 文献模型的风险因素参考分层与文献建议的复查间隔参考，均只是对录入数据的计算结果，不构成诊断或治疗建议。是否采纳、如何处理，由使用者结合临床检查独立判断。',
      ],
    },
    {
      title: '二、适用对象',
      body: [
        '本工具面向口腔专业人员，用于其执业中的检查记录。使用者应具备相应专业背景，并对录入数据的真实性、完整性负责。',
        '请勿将本工具用于向患者提供诊断结论或治疗方案，也不要把统计与参考分层结果表述为诊断意见。',
      ],
    },
    {
      title: '三、账号',
      body: [
        '网页版需要注册账号。账号仅限本人使用，请妥善保管密码；账号下发生的操作视为本人操作。',
        '运营者可根据注册审批设置决定是否开放注册、是否需要审批；对滥用、攻击系统或录入明显无关内容的账号，运营者可停用。',
      ],
    },
    {
      title: '四、数据',
      body: [
        '你录入的患者与检查数据保存在运营者服务器上，仅你的账号可见，不同账号之间相互隔离。运营者不出售这些数据，也不将其用于本工具运行以外的目的。',
        '患者数据属于敏感个人信息。录入前，你应取得患者同意，或先做脱敏处理；能用病历号的尽量不用姓名等直接标识。是否录入、录入哪些字段，由你决定并负责。',
        '数据保存至你删除相应记录或注销账号为止。删除为软删除：记录不再显示和统计，但可能在备份中保留一段时间后随备份轮换清除。你可以随时在工具内删除记录；需要导出或彻底删除账号及全部数据时，通过 GitHub Issues 联系运营者。',
        '建议定期自行导出或打印备份。本工具免费提供，不保证服务持续可用，也不保证数据不丢失；因停机、故障、误操作等造成的数据损失，运营者不承担赔偿责任。',
      ],
    },
    {
      title: '五、移动端语音与第三方服务',
      body: [
        '安卓版的语音识别在本机离线完成；把识别文字转成填表指令需要你自行配置 LLM 接口，口述文字会发送到你配置的接口处理。是否配置、配置哪家接口由你决定，请先确认该接口的数据处理条款，口述时避免说出患者姓名等直接标识。',
        '网页版注册验证码邮件由第三方邮件服务发送，邮箱地址会经该服务传输。',
      ],
    },
    {
      title: '六、免责',
      body: [
        '统计数值由录入数据计算得出，录入有误则结果有误，请核对后再使用。',
        'PRA 参考分层基于公开文献模型，模型本身有适用范围和局限，不能替代临床检查与判断。因使用本工具的统计或参考结果作出的临床决定，责任由作出决定者承担。',
        '本工具按现状免费提供，不作任何明示或默示的保证。',
      ],
    },
    {
      title: '七、协议变更与联系',
      body: [
        '本协议可能更新，更新后在本页公布，继续使用即视为接受。重大变更会尽量提前说明。',
        `问题、导出与删除请求、意见反馈，请通过 GitHub 仓库 Issues 联系：${ISSUES_URL}`,
      ],
    },
  ],
};

const PRIVACY_ZH: LegalDoc = {
  title: '隐私政策',
  updated: '更新日期：2026-12-19',
  intro:
    '本政策说明 PerioChart 网页版收集哪些信息、如何使用和保护。桌面版数据只保存在本机，不适用本政策的服务器部分。',
  sections: [
    {
      title: '一、收集的信息',
      body: [
        '账号信息：用户名、邮箱、加密后的密码哈希。注册时通过邮箱验证码确认邮箱可用。',
        '你录入的业务数据：患者基本信息（姓名、病历号、性别、出生日期等，以你实际录入为准）与牙周检查记录。其中医疗健康信息属于敏感个人信息。',
        '运行日志：登录与操作审计、限流与验证码状态、必要的访问日志，用于安全与排障。',
      ],
    },
    {
      title: '二、使用目的',
      body: [
        '账号信息用于登录、找回与审批管理；业务数据仅用于向你本人展示、统计、打印和导出；日志用于防止滥用和定位故障。',
        '运营者不出售个人信息，不将其用于广告，不用于本工具运行以外的目的，也不向无关第三方提供。',
      ],
    },
    {
      title: '三、患者数据的责任划分',
      body: [
        '患者数据由你决定是否录入、录入哪些字段。录入前请取得患者同意或做脱敏处理，建议优先使用病历号而非姓名。',
        '运营者只提供存储与计算，不核实患者数据的来源与授权情况；因录入未经授权的患者数据产生的责任由录入者承担。',
      ],
    },
    {
      title: '四、保存与删除',
      body: [
        '数据保存在运营者服务器上，保存至你删除记录或注销账号为止。删除为软删除，记录不再显示，备份中的副本随备份轮换清除。',
        '你可以随时删除自己录入的记录；需要导出全部数据或注销账号并删除全部数据时，通过 GitHub Issues 联系运营者，核实账号后处理。',
      ],
    },
    {
      title: '五、安全措施',
      body: [
        '传输使用 HTTPS；密码以哈希形式存储；账号之间数据隔离，接口按账号校验归属；登录有失败限流与图形验证码；管理员不能查看其他用户的患者数据。',
        '没有系统能保证绝对安全。发现异常登录或数据问题，请及时通过 GitHub Issues 联系。',
      ],
    },
    {
      title: '六、第三方处理',
      body: [
        '注册验证码邮件经第三方邮件服务发送，邮箱地址会经其传输。',
        '安卓版语音转填表指令使用你自行配置的 LLM 接口，口述文字发送至该接口；运营者不经手这部分数据，也无法控制该接口的处理方式。',
        '通过 Gingiva 账号（SSO）登录时，本工具从统一账号服务获取邮箱与昵称用于绑定账号，不获取其密码。',
      ],
    },
    {
      title: '七、你的权利与联系',
      body: [
        '你可以查询、更正、导出、删除自己账号下的数据，也可以注销账号。行使这些权利或对本政策有疑问，请通过 GitHub 仓库 Issues 联系：' +
          ISSUES_URL,
        '本政策可能更新，更新后在本页公布。',
      ],
    },
  ],
};

const TERMS_EN: LegalDoc = {
  title: 'Terms of Use',
  updated: 'Last updated: 2026-12-19',
  intro:
    'PerioChart (the "Tool") is a recording and statistics tool for periodontal examination data. By registering or using the Tool you agree to these Terms and the Privacy Policy.',
  sections: [
    {
      title: '1. Nature of the Tool',
      body: [
        'The Tool records periodontal examination data (probing depth, recession, bleeding on probing, plaque, mobility, furcation, etc.) and computes summaries and comparisons over time from the data you enter.',
        'The Tool is not a medical device and does not provide diagnosis, treatment or any other medical service. Statistics shown in the Tool, and the risk-factor reference stratification and literature-suggested recall interval based on the Lang & Tonetti model, are computations over entered data only. They are not diagnostic or treatment advice. Clinical decisions remain with the treating professional.',
      ],
    },
    {
      title: '2. Intended users',
      body: [
        'The Tool is intended for dental professionals recording examinations in their practice. You are responsible for the accuracy and completeness of the data you enter.',
        'Do not use the Tool to give patients a diagnosis or treatment plan, and do not present its statistics or reference stratification as a diagnostic opinion.',
      ],
    },
    {
      title: '3. Accounts',
      body: [
        'The web version requires an account. Keep your password to yourself; actions under your account are treated as yours.',
        'The operator may open or close registration and may require approval. Accounts that abuse or attack the system may be disabled.',
      ],
    },
    {
      title: '4. Data',
      body: [
        'Patient and examination data you enter is stored on the operator\'s server and is visible only to your account; accounts are isolated from each other. The operator does not sell this data and does not use it for any purpose other than running the Tool.',
        'Patient data is sensitive personal information. Before entering it, obtain the patient\'s consent or de-identify it; prefer record numbers over names where possible. What you enter is your decision and your responsibility.',
        'Data is kept until you delete the records or close your account. Deletion is soft deletion: records no longer appear or count in statistics, and copies in backups are removed as backups rotate. To export your data or have your account and all data deleted, contact the operator via GitHub Issues.',
        'Export or print your own backups regularly. The Tool is provided free of charge, with no guarantee of availability or against data loss.',
      ],
    },
    {
      title: '5. Mobile voice entry and third parties',
      body: [
        'Speech recognition in the Android app runs offline on the device. Turning transcripts into chart entries requires an LLM endpoint you configure yourself; dictated text is sent to that endpoint. Check its data terms first, and avoid dictating patient names or other direct identifiers.',
        'Registration verification emails are sent through a third-party mail service, which necessarily handles your email address.',
      ],
    },
    {
      title: '6. Disclaimer',
      body: [
        'Statistics are computed from entered data; wrong input means wrong output. Check before use.',
        'The PRA reference stratification is based on a published literature model with its own scope and limits. It does not replace clinical examination and judgement. Responsibility for clinical decisions rests with the person making them.',
        'The Tool is provided free of charge, as is, without warranties of any kind.',
      ],
    },
    {
      title: '7. Changes and contact',
      body: [
        'These Terms may change; updates are posted on this page and continued use means acceptance.',
        `Questions, export and deletion requests, and feedback: ${ISSUES_URL}`,
      ],
    },
  ],
};

const PRIVACY_EN: LegalDoc = {
  title: 'Privacy Policy',
  updated: 'Last updated: 2026-12-19',
  intro:
    'This policy explains what the PerioChart web version collects and how it is used and protected. The desktop version keeps data on your own computer; the server parts below do not apply to it.',
  sections: [
    {
      title: '1. What is collected',
      body: [
        'Account information: username, email, and a hashed password. Email ownership is confirmed with a verification code at registration.',
        'Data you enter: patient details (name, record number, sex, date of birth, as entered) and periodontal examination records. Health information is sensitive personal information.',
        'Operational logs: login and audit records, rate-limit and captcha state, and access logs needed for security and troubleshooting.',
      ],
    },
    {
      title: '2. How it is used',
      body: [
        'Account information is used for login, recovery and approval management. Entered data is used only to display, summarise, print and export it back to you. Logs are used to prevent abuse and diagnose faults.',
        'The operator does not sell personal information, does not use it for advertising, and does not share it with unrelated third parties.',
      ],
    },
    {
      title: '3. Responsibility for patient data',
      body: [
        'You decide whether and what patient data to enter. Obtain patient consent or de-identify first; record numbers are preferable to names.',
        'The operator provides storage and computation only and does not verify the source or authorisation of patient data. Responsibility for entering unauthorised patient data rests with the person entering it.',
      ],
    },
    {
      title: '4. Retention and deletion',
      body: [
        'Data is stored on the operator\'s server until you delete the records or close your account. Deletion is soft deletion; backup copies are removed as backups rotate.',
        'You can delete your records at any time. To export all your data or close your account and delete everything, contact the operator via GitHub Issues.',
      ],
    },
    {
      title: '5. Security',
      body: [
        'Traffic uses HTTPS; passwords are stored hashed; accounts are isolated and every request is checked against the owning account; login has rate limiting and a captcha after repeated failures; administrators cannot view other users\' patient data.',
        'No system is absolutely secure. Report abnormal logins or data problems via GitHub Issues.',
      ],
    },
    {
      title: '6. Third-party processing',
      body: [
        'Verification emails go through a third-party mail service, which handles your email address in transit.',
        'Voice-to-chart conversion in the Android app uses an LLM endpoint you configure; dictated text goes to that endpoint. The operator does not handle that data and cannot control how the endpoint processes it.',
        'When you sign in with a Gingiva account (SSO), the Tool receives your email and display name from the account service to link your account. It does not receive your password.',
      ],
    },
    {
      title: '7. Your rights and contact',
      body: [
        'You may access, correct, export and delete the data under your account, and close your account. To exercise these rights or ask about this policy: ' +
          ISSUES_URL,
        'This policy may change; updates are posted on this page.',
      ],
    },
  ],
};

const DOCS: Record<string, LegalDoc> = {
  '/terms': TERMS_ZH,
  '/privacy': PRIVACY_ZH,
  '/terms/en': TERMS_EN,
  '/privacy/en': PRIVACY_EN,
};

export function LegalPage({ pathname }: { pathname: string }) {
  const doc = DOCS[pathname.replace(/\/+$/, '') || '/'];
  if (!doc) return null;
  const en = pathname.endsWith('/en');
  const other = pathname.startsWith('/terms')
    ? en
      ? '/privacy/en'
      : '/privacy'
    : en
      ? '/terms/en'
      : '/terms';
  const zhPath = pathname.replace(/\/en$/, '');
  return (
    <>
      <header>
        <div className="nav">
          <a className="logo" href="/" style={{ color: 'inherit', textDecoration: 'none' }}>
            <img src="/logo.svg" alt="" />
            PerioChart 牙周检查表
          </a>
          <div className="sp" />
          <a href="/dsl">DSL</a>
          <a href="/plugin">{en ? 'Plugin' : '插件'}</a>
          <a href={zhPath}>中文</a>
          <a href={`${zhPath}/en`}>English</a>
          <a className="btn" href="/app/">
            {en ? 'Open workbench' : '进入工作台'}
          </a>
        </div>
      </header>
      <main className="legal">
        <h1>{doc.title}</h1>
        <p className="legal-updated">{doc.updated}</p>
        <p>{doc.intro}</p>
        {doc.sections.map((section) => (
          <section key={section.title} className="legal-section">
            <h2>{section.title}</h2>
            {section.body.map((paragraph) => (
              <p key={paragraph.slice(0, 32)}>{paragraph}</p>
            ))}
          </section>
        ))}
        <p className="legal-links">
          <a href={other}>{other.startsWith('/terms') ? (en ? 'Terms of Use' : '用户协议') : en ? 'Privacy Policy' : '隐私政策'}</a>
          {' · '}
          <a href={ISSUES_URL}>GitHub Issues</a>
        </p>
      </main>
      <footer>
        <div className="foot">
          <span>© 2026 PerioChart</span>
          <a href="/dsl">DSL</a>
          <a href="/plugin">{en ? 'Plugin' : '插件'}</a>
          <a href="/terms">用户协议</a>
          <a href="/privacy">隐私政策</a>
          <a href="/terms/en">Terms</a>
          <a href="/privacy/en">Privacy</a>
          <div className="sp" />
          <span>periochart.gingiva.top</span>
        </div>
      </footer>
    </>
  );
}

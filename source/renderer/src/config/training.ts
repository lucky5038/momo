/** 05 培训：按模块的流程地图 + 单据六问（5W1H）+ 照着点（菜单路径与点击顺序） */

export interface TrainNode {
  key: string
  name: string
  role: string
  qcOnly?: boolean
}

export interface TrainChain {
  key: string
  name: string
  nodes: string[]
  qcOnly?: boolean
}

/** 一步点哪：text 是动作，field 是这一步要录的字段/按钮（显示成小标签） */
export interface TrainAction {
  text: string
  field?: string
}

/** 5W1H：做什么 / 为什么做 / 谁做 / 什么时候做 / 交给谁 / 怎么做对
 *  + 在哪儿点 / 照着点 / 坑 / 产出 —— 让新人照着就能做出来 */
export interface TrainDoc {
  key: string
  what: string
  why: string
  who: string[]
  when: string
  where: string
  how: string[]
  /** 菜单路径，例如「基本信息 → 供应商信息」 */
  menu?: string
  /** 照着点的顺序 */
  actions?: TrainAction[]
  /** 这一步常见的坑 */
  traps?: string[]
  /** 这一步做完产出什么 */
  output?: string
}

export interface TrainForm {
  code: string
  name: string
  file?: string
}

export interface TrainModule {
  key: string
  name: string
  nodes: TrainNode[]
  chains: TrainChain[]
  docs: Record<string, TrainDoc>
  forms: TrainForm[]
  qcToggle?: boolean
}

const BUY_NODES: TrainNode[] = [
  { key: 'sup', name: '供应商信息', role: '采购 / 主数据' },
  { key: 'price', name: '供应商商品价格', role: '采购' },
  { key: 'req', name: '请购单', role: '仓管 / 使用部门' },
  { key: 'draft', name: '采购底稿', role: '采购' },
  { key: 'po', name: '采购单', role: '采购' },
  { key: 'change', name: '采购变更单', role: '采购' },
  { key: 'qc', name: '检验', role: 'QC', qcOnly: true },
  { key: 'recv', name: '进货单', role: '仓管 / 采购' },
  { key: 'sub', name: '委外单', role: '采购' },
  { key: 'so', name: '订单', role: '业务' },
  { key: 'mrp', name: '物料需求', role: 'PMC' },
]

const BUY_DOCS: Record<string, TrainDoc> = {
  sup: {
    key: 'sup',
    what: '把供应商建进系统，采购单才有供应商可选，单价才有地方取',
    why: '对账单、报表、发票抬头全看这里的名称，建错了后面一直错',
    who: ['采购 / 主数据'],
    when: '项目一开始就建，不要等开单再补',
    where: '后面采购单、进货单、应付对账都用它',
    how: ['简称要短，报表列宽有限', '全称按营业执照抬头录，一个字都别改'],
    menu: '基本信息 → 供应商信息（TPAGC16）',
    actions: [
      { text: '点「新增」，进入录入状态', field: '新增' },
      { text: '录供应商简称（对账、报表都显示简称，别写太长）', field: '供应商简称' },
      { text: '录供应商全称，按营业执照抬头一模一样', field: '供应商全称' },
      { text: '这家是委外供应商，就选「委外仓」；普通供应商不用选', field: '委外仓' },
      { text: '录主联系人和联系电话', field: '联系人 / 联系电话' },
      { text: '点放大镜选「采购人」，后面这张供应商的单据都归他', field: '采购人' },
      { text: '录营业地址（寄合同、对账单用）', field: '营业地址' },
      { text: '切到「交易信息」页签，把付款条件、税率、交易币别补齐', field: '交易信息' },
      { text: '点「保存」，左下角状态变成已保存才算完', field: '保存' },
    ],
    traps: ['简称重复会导致报表串户，建之前先搜一遍有没有建过', '全称写错，合同和发票抬头就对不上'],
    output: '供应商清单（可整理成表批量导入）',
  },
  price: {
    key: 'price',
    what: '记下这家供应商这个料多少钱，采购单取价就靠它',
    why: '没有价格档，采购单取不到单价，得每次手工填',
    who: ['采购'],
    when: '供应商建档之后、下第一张采购单之前',
    where: '采购单取价、对账核价都用它',
    how: ['单价有效期要填，过期就不取价了', '同一料号有多个供应商时，各自维护各自的价'],
    menu: '基本信息 → 供应商信息 → 供应商商品价格（TPAGC17）｜核价单：采购管理 → 采购管理 → 核价单（PURCC05）',
    actions: [
      { text: '先看客户有没有报价流程：有就走「核价单」，没有就手工维护价格档', field: '核价单' },
      { text: '手工维护：选供应商 → 选料号 → 录单价、生效日期', field: '单价 / 生效日期' },
      { text: '有核价单的，核价单审核后会自动回写到价格档', field: '审核' },
      { text: '进货单审核后也能回写最新单价，三种来源以最后为准', field: '进货单回写' },
    ],
    traps: ['价格档不填有效期，跨年取价会取到旧价', '同一料号建了重复价格档，取价取到哪条不一定'],
    output: '供应商商品价格档（决定采购单默认单价）',
  },
  req: {
    key: 'req',
    what: '缺料或额外要用料时，提的申请单',
    why: '告诉采购要买什么、买多少、什么时候要',
    who: ['仓管 / 使用部门'],
    when: '发现缺料时，或知道下周要生产时',
    where: '交给采购，比价后下采购单',
    how: ['写清料号、数量、需要日期', '先查库存和未结采购，避免重复买'],
    menu: '采购管理 → 请购管理 → 请购单（PURCC02）',
    actions: [
      { text: '点「新增」，选请购部门、请购人' },
      { text: '加行：选料号、录数量、需求日期', field: '料号 / 数量 / 需求日期' },
      { text: '保存后提交审核，审核通过采购才看得到', field: '审核' },
    ],
    traps: ['需求日期不填，采购排不出先后', '请购单不审核，采购底稿/采购单取不到这张单'],
    output: '请购单（采购取单的依据）',
  },
  draft: {
    key: 'draft',
    what: '把要采购的料汇总成一张清单',
    why: '多料号、多供应商先汇总，避免漏买和重复买',
    who: ['采购'],
    when: '物料需求算完之后',
    where: '从底稿生成采购单',
    how: ['核对料号、数量和需求日期', '单价以采购单为准'],
    menu: '采购管理 → 采购管理 → 采购底稿（PURCC03）',
    actions: [
      { text: '点「新增」或从物料需求带入，形成底稿明细' },
      { text: '按供应商拆：同一供应商的料才能合成一张采购单', field: '供应商' },
      { text: '核对数量和需求日期，必要时手工调整', field: '数量 / 需求日期' },
      { text: '点「生成采购单」，选要生成的行', field: '生成采购单' },
    ],
    traps: ['底稿不审核，采购单的抛转列表里选不到它', '同一料号分给两家供应商，价格档要都有，否则取不到价'],
    output: '采购底稿 → 采购单',
  },
  po: {
    key: 'po',
    what: '向供应商正式下单',
    why: '价格、数量、交期写在这张单上，是对供应商的承诺',
    who: ['采购'],
    when: '请购审批完，或采购底稿出来之后',
    where: '供应商送货来，仓管做进货单',
    how: ['供应商、单价、交期要核对清楚', '一次下单、分批到货的，收货时要拆着收'],
    menu: '采购管理 → 采购管理 → 采购单（PURCC04）',
    actions: [
      { text: '点「新增」，或在底稿里点「生成采购单」', field: '新增' },
      { text: '选供应商，系统按价格档带出默认单价', field: '供应商 / 单价' },
      { text: '选料号、录数量、交期，确认税率与币别', field: '料号 / 数量 / 交期' },
      { text: '保存后必须点「审核」，不审核进货单选不到这张单', field: '审核' },
    ],
    traps: ['生成后不审核，是最常见的坑——进货单取不到单', '单价为 0 会导致抛转/入库金额为 0', '已经审核的采购单不能直接反审，要走走变更单'],
    output: '已审核采购单（进货单的取单来源）',
  },
  change: {
    key: 'change',
    what: '采购单已经审核、但还要改数量/交期/价格时走的单',
    why: '审核后的单不能直接改，改了就丢了审批痕迹',
    who: ['采购'],
    when: '采购单已审核，供应商要求改数量或交期时',
    where: '变更单审核后，采购单按变更后的内容执行',
    how: ['能不改就不改，改之前先跟供应商书面确认', '变更记录要留，对账时以变更后为准'],
    menu: '采购管理 → 采购管理 → 采购变更单（PURCC07）',
    actions: [
      { text: '点「新增」，选要变更的原采购单', field: '原采购单' },
      { text: '改数量、交期或单价，写明变更原因', field: '数量 / 交期 / 原因' },
      { text: '保存并审核，采购单按新内容执行', field: '审核' },
    ],
    traps: ['直接反审采购单会破坏审批痕迹，客户审计时不认'],
    output: '采购变更记录（对账按变更后执行）',
  },
  qc: {
    key: 'qc',
    what: '来料先检，合格才让入库',
    why: '把不合格的料挡在仓库外，别让它上生产线',
    who: ['QC'],
    when: '货到之后、入库之前',
    where: '合格转进货单入库；不合格退供应商',
    how: ['抽检比例按客户自己的规定', '不合格要留证据（照片、检验记录）'],
    menu: '检验管理 → 进货检验管理 → 进货检验单（QMSCC02）｜先有进货单才能开检',
    actions: [
      { text: '仓管先做进货单并保存（先不要审核）', field: '进货单' },
      { text: 'QC 选这张进货单开检验单', field: '进货单号' },
      { text: '录检验数量、合格/不合格数量', field: '检验数量 / 不良数量' },
      { text: '判定：合格入库 / 让步接收 / 退回', field: '判定' },
      { text: '判定结果回写进货单，仓管再审核入库', field: '回写' },
    ],
    traps: ['没做进货单就开检验单，挂不上', '判定不回写，进货单数量还是全数，库存会多'],
    output: '进料检验单 + 合格数量回写',
  },
  recv: {
    key: 'recv',
    what: '记录这一次实际收到多少',
    why: '供应商把料送来了，进货单是采购这笔生意落地的凭据',
    who: ['仓管：收货点数、录实际到货数量', '采购：核对单价与供应商'],
    when: '货到当天，或第二天上班先补',
    where: '审核后这张单就生效，采购这一段结束；质量问题退回走退货',
    how: ['照实收货，按实际到货数量录', '和采购单不一致时，先跟采购确认', '单价默认带采购单的'],
    menu: '采购管理 → 采购入库 → 进货单（PURJC06）',
    actions: [
      { text: '点「新增」，选供应商', field: '供应商' },
      { text: '点「取单」把已审核的采购单带进来', field: '取单' },
      { text: '按实际到货数量录，不一致就改数量', field: '进货数量' },
      { text: '确认单价、税率、仓库，保存', field: '单价 / 仓库' },
      { text: '有检验的先等 QC 判定回来，再点「审核」入库', field: '审核' },
    ],
    traps: ['取不到单，八成是采购单没审核', '数量按实收录，别照抄采购单', '审核前改了数量要重新保存'],
    output: '已审核进货单（库存增加、应付入库）',
  },
  sub: {
    key: 'sub',
    what: '料要拿出去给别人加工时走的单',
    why: '出去多少料、回来多少成品，得有凭据',
    who: ['采购'],
    when: '有委外加工需求时',
    where: '委外完工后回来做进货',
    how: ['预完工日要填，便于跟催', '发出料和收回料的对应关系要清楚'],
    menu: '生产管理 → 委外管理 → 委外单（SGMZC02）',
    actions: [
      { text: '点「新增」，选委外供应商（供应商档案里要勾委外仓）', field: '供应商 / 委外仓' },
      { text: '录发出料号与数量、成品料号与数量', field: '发出 / 收回' },
      { text: '填预完工日，保存并审核', field: '预完工日' },
    ],
    traps: ['供应商没勾委外仓，委外单选不到', '发出料与收回成品数量不匹配，成本会算歪'],
    output: '委外单（追加工进度用）',
  },
  so: {
    key: 'so',
    what: '记下客户要什么、要多少、什么时候要',
    why: '客户下单了，后面买料、排产全都从这里开始',
    who: ['业务'],
    when: '客户确认订单之后立刻录',
    where: 'PMC 按订单跑物料需求',
    how: ['数量和交期跟客户确认清楚', '订单改了要同步改，不然后面全错'],
    menu: '订单管理 → 订单',
    actions: [
      { text: '点「新增」，选客户、录单号与交期', field: '客户 / 交期' },
      { text: '加行：选成品料号、数量、单价', field: '料号 / 数量' },
      { text: '保存并审核，PMC 才能拿它跑物料需求', field: '审核' },
    ],
    traps: ['订单不审核，物料需求跑不出这张单'],
    output: '已审核订单（物料需求的来源）',
  },
  mrp: {
    key: 'mrp',
    what: '按订单算出这一批要买多少',
    why: '买多少由订单决定，不是凭经验估',
    who: ['PMC'],
    when: '接到订单、排产之前',
    where: '结果生成采购底稿，交给采购',
    how: ['现有库存和未结采购要扣掉，避免多买', '按客户习惯确认是否含损耗'],
    menu: '物料需求 → 物料需求计算',
    actions: [
      { text: '选订单范围、参与计算的仓库', field: '订单 / 仓库' },
      { text: '执行计算，展开看每个料的需求量', field: '计算' },
      { text: '确认无误后抛转到采购底稿', field: '抛转' },
    ],
    traps: ['BOM 主件设成采购件，子件不会跑出需求', '现有库存、在途采购没参与计算会多买'],
    output: '采购底稿（采购取单来源之一）',
  },
  insp: {
    key: 'insp',
    what: '记下这一批来料的检验结果',
    why: '结果落在单据上，后面追责、退货才有依据',
    who: ['QC'],
    when: '到货后逐批检',
    where: '判定后把合格数量回写进货单',
    how: ['检验单要挂到对应的进货单上', '一批到货一次检验，不要混批'],
    menu: '检验管理 → 进货检验管理 → 进货检验单（QMSCC02）',
    actions: [
      { text: '选进货单开检验单', field: '进货单号' },
      { text: '录抽样数、不良数、不良原因', field: '抽样 / 不良' },
      { text: '保存，等判定', field: '保存' },
    ],
    traps: ['一批多次检验没合并，统计数据会重复'],
    output: '检验记录（可查、可追责）',
  },
  judge: {
    key: 'judge',
    what: '决定这一批料收还是不收',
    why: '决定这批料能不能进仓库、能不能投产',
    who: ['QC'],
    when: '检验完成之后',
    where: '合格入库；不合格退供应商，采购去谈',
    how: ['不合格要通知采购和供应商', '让步接收要有人签字确认'],
    menu: '检验管理 → 进货检验管理 → 进货检验单（QMSCC02）→ 判定',
    actions: [
      { text: '在检验单上做判定：合格 / 让步接收 / 退回', field: '判定' },
      { text: '让步接收要写审批人', field: '审批人' },
      { text: '判定后回写进货单合格数量', field: '回写' },
    ],
    traps: ['判定后不回写，库存按全数入账'],
    output: '判定结果 + 合格数量',
  },
}

export const TRAIN_MODULES: TrainModule[] = [
  {
    key: 'buy',
    name: '采购',
    nodes: BUY_NODES,
    qcToggle: true,
    chains: [
      { key: 'master', name: '主数据前置', nodes: ['sup', 'price'] },
      { key: 'kit', name: '套料采购', nodes: ['so', 'mrp', 'draft', 'po', 'qc', 'recv'] },
      { key: 'casual', name: '零星采购', nodes: ['req', 'po', 'qc', 'recv'] },
      { key: 'change', name: '改单', nodes: ['change'] },
      { key: 'sub', name: '委外', nodes: ['sub'] },
    ],
    docs: BUY_DOCS,
    forms: [
      { code: 'SI-501', name: '关键用户培训计划表', file: '易助实施方法V8.3\\5. 教育训练\\SI-501 关键用户培训计划表.docx' },
      { code: 'SI-502', name: '企业内部训练计划表', file: '易助实施方法V8.3\\5. 教育训练\\SI-502 企业内部训练计划表.xlsx' },
      { code: 'SI-503', name: '培训签到表', file: '易助实施方法V8.3\\5. 教育训练\\SI-503 教育训练签到表.docx' },
      { code: 'SI-505', name: '操作手册', file: '易助实施方法V8.3\\5. 教育训练\\SI-505 易助ERP操作手册.pdf' },
      { code: 'SI-507', name: '课后练习剧本', file: '易助实施方法V8.3\\5. 教育训练\\SI-507 易助ERP课后练习剧本.xlsx' },
      { code: 'SI-508', name: '月度经营会报表', file: '易助实施方法V8.3\\5. 教育训练\\SI-508 月度经营会必看报表.docx' },
      { code: 'MANUAL-BUY', name: '采购模块操作手册', file: '易助客户各模块操作手册2023\\采购模块.pdf' },
    ],
  },
]

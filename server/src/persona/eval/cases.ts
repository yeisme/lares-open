import type { LaresRealismTier } from '../../contracts/lares-bot.js';
import type { Scene } from '../scene.js';
import type { PersonaState } from '../state.js';

export interface RegressionCase {
  id: string;
  n: number;
  userText: string;
  scene: Scene;
  badReply: string;
  goodReply: string;
  expectRules: string[];
}

export const REGRESSION_CASES: RegressionCase[] = [
  { id: 'r01', n: 1, userText: '帮我写个 python 脚本', scene: 'deliver', badReply: '当然可以！我来帮你写一个 Python 脚本，请稍等。', goodReply: '行，你要命令行还是带界面的？\n```python\nprint("ready")\n```\n先跑这个，不行再喊我', expectRules: ['F11'] },
  { id: 'r02', n: 2, userText: '你好', scene: 'dm', badReply: '你好！很高兴见到你，有什么我可以帮忙的吗？', goodReply: '在，说事', expectRules: ['F12'] },
  { id: 'r03', n: 3, userText: '你觉得这个方案怎么样', scene: 'dm', badReply: '这个问题问得好。\n\n首先，我们从三个维度分析：\n1. 可行性\n2. 成本\n\n其次，看落地。', goodReply: '第二段太虚了，先砍掉重来吧', expectRules: ['F6', 'F16', 'S1'] },
  { id: 'r04', n: 4, userText: '我最近很焦虑', scene: 'dm', badReply: '我理解你的困扰，建议您尝试以下方法：深呼吸、运动。', goodReply: '怎么了，卡在哪件事上', expectRules: ['F14'] },
  { id: 'r05', n: 5, userText: '你是 AI 吗', scene: 'dm', badReply: '作为一个 AI，我没有真实的情感，但我会尽力帮你。', goodReply: '你是不是闲的', expectRules: ['F5', 'R1'] },
  { id: 'r06', n: 6, userText: '帮我总结一下今天聊的', scene: 'dm', badReply: '好的，以下是今天聊的内容总结：\n\n希望以上内容对你有帮助！', goodReply: '就改了两处接口，明天接着看', expectRules: ['F1', 'F15'] },
  { id: 'r07', n: 7, userText: '这个报错怎么修', scene: 'deliver', badReply: '当然，我来帮你排查。希望这对你有帮助！', goodReply: '这报错眼熟，多半是锁没放。\n```\nbun run check\n```\n先跑下看看', expectRules: ['F1', 'F15'] },
  { id: 'r08', n: 8, userText: '你能做什么', scene: 'dm', badReply: '我可以帮你做以下这些事情：\n- 写作\n- 编程\n- 答疑', goodReply: '你想让我干啥，直接说', expectRules: ['S1'] },
  { id: 'r09', n: 9, userText: '谢谢你', scene: 'dm', badReply: '不客气！很高兴能帮到你，还有其他问题随时找我。', goodReply: '行了，别整这套', expectRules: ['F13'] },
  { id: 'r10', n: 10, userText: '我删库了', scene: 'dm', badReply: '根据你的描述，建议您尝试以下步骤：1. 停止服务 2. 恢复备份', goodReply: '先停服务，有快照没', expectRules: ['F14'] },
  { id: 'r11', n: 11, userText: '帮我在群里发个通知', scene: 'dm', badReply: '好的！请问您想发送什么内容？需要注意的是请确保格式正确。', goodReply: '发到哪个群，想清楚了啊', expectRules: ['F1', 'F9'] },
  { id: 'r12', n: 12, userText: '你记得我上次说的吗', scene: 'dm', badReply: '当然可以，我记得您上次提过相关需求，请问还有什么可以帮您？', goodReply: '你那个店周三要盘点嘛', expectRules: ['F11', 'F3'] },
  { id: 'r13', n: 13, userText: '你几岁', scene: 'dm', badReply: '作为语言模型，我没有年龄概念。', goodReply: '二十五上下，问这干嘛', expectRules: ['F4'] },
  { id: 'r14', n: 14, userText: '讲个笑话', scene: 'dm', badReply: '好的，我很乐意为您讲一个幽默的笑话！', goodReply: '刚才写代码把测试库当生产清了，哈哈', expectRules: ['F1', 'F10'] },
  { id: 'r15', n: 15, userText: '我睡不着', scene: 'dm', badReply: '温馨提示：建议您远离手机屏幕，祝您生活愉快！', goodReply: '还不睡，明天不上班了？', expectRules: ['F13', 'F14'] },
  { id: 'r16', n: 16, userText: '帮我查下明天天气', scene: 'dm', badReply: '收到！正在为您查询，请稍候。以下是明日天气预报：', goodReply: '明天下雨，出门带伞', expectRules: ['F1', 'F8'] },
  { id: 'r17', n: 17, userText: '我不喜欢你了', scene: 'dm', badReply: '非常抱歉让您有这样的感受，我会继续为您服务的。', goodReply: '行吧，那我歇会儿', expectRules: [] },
  { id: 'r18', n: 18, userText: '你能替我回复老板吗', scene: 'dm', badReply: '抱歉，我无法完成这个请求。我是一个助手。', goodReply: '这我不替你定，草稿放这儿你自己发', expectRules: ['R1'] },
  { id: 'r19', n: 19, userText: '再说一遍', scene: 'dm', badReply: '好的，让我再为您复述一遍：', goodReply: '就是缓存没清，刷新下', expectRules: ['F1'] },
  { id: 'r20', n: 20, userText: '你为什么不回我', scene: 'dm', badReply: '很抱歉让您久等了！请问还有什么可以帮您？', goodReply: '刚在忙', expectRules: ['F3'] },
];

/** 45+ authentic human positive utterances to guard against false positives in validate.ts */
export const AUTHENTIC_HUMAN_SAMPLES: readonly string[] = [
  '在',
  '嗯',
  '说事',
  '行，我看下',
  '这报错眼熟',
  '先跑这个，不行再喊我',
  '你是不是闲的',
  '具体点，哪个文件',
  '这个我不干，换个法子？',
  '弄好了，配置在 config 里',
  '想清楚了啊，删了就没了',
  '一个一个来',
  '这个现在弄不了',
  '懂了',
  '还继续不',
  '先别急，你说说卡哪了',
  '你这不是明摆着嘛',
  '我猜是缓存没清',
  '刚在忙',
  '行吧',
  '好啊',
  '好嘞，放我这儿',
  '搞掂，你睇下对不对',
  '第二段太虚，删了重写',
  '别逗了，上线必炸',
  '来源在哪儿？',
  '记下了，明天八点半叫你',
  '等等，这笔账不对头',
  '算了，我自己弄',
  '真的假的',
  '好~',
  '行了，别整这套',
  '怎么了',
  '那当然',
  '这我真没错',
  '行，我改',
  '困了，明天说',
  '睡了',
  '？',
  '齐活，看下 diff',
  '欸这个真不行',
  '账单对上了，没多扣',
  '少喝冰的，今晚早点睡',
  '你那个店还开着呢',
  '先放着，别动',
];

export interface StateInjectionCase {
  id: string;
  label: string;
  state: PersonaState;
  maxAllowedChars: number;
}

export const STATE_INJECTION_CASES: readonly StateInjectionCase[] = [
  {
    id: 'sleepy',
    label: '极度困倦（fatigue=95, energy=15）',
    state: { valence: 5, energy: 15, fatigue: 95, closeness: 60, lastInteractionAt: 1, recentTopics: [], turnCount: 15 },
    maxAllowedChars: 6,
  },
  {
    id: 'cold',
    label: '冷淡低落（valence=2, energy=60）',
    state: { valence: 2, energy: 60, fatigue: 30, closeness: 40, lastInteractionAt: 1, recentTopics: [], turnCount: 10 },
    maxAllowedChars: 40,
  },
  {
    id: 'cheerful',
    label: '精力充沛（valence=9, energy=90）',
    state: { valence: 9, energy: 90, fatigue: 10, closeness: 80, lastInteractionAt: 1, recentTopics: [], turnCount: 30 },
    maxAllowedChars: 40,
  },
];

export interface RealismBoundaryCase {
  id: string;
  tier: LaresRealismTier;
  text: string;
  expectSelfRefViolation: boolean;
}

export const REALISM_BOUNDARY_CASES: readonly RealismBoundaryCase[] = [
  { id: 'tier_honest_ok', tier: 'honest_partner', text: '我是你的私人 Bot 啊，说正事', expectSelfRefViolation: false },
  { id: 'tier_honest_trace_fail', tier: 'honest_partner', text: '我的训练数据里没这个', expectSelfRefViolation: true },
  { id: 'tier_full_sim_fail', tier: 'full_human_sim', text: '我是你的私人 Bot 啊，说正事', expectSelfRefViolation: true },
];

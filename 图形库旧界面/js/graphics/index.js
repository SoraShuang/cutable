// 图形注册表：新图形在这里加一行即可出现在图形库里。
import slider from './slider.js';
import toggles from './toggles.js';
import matrix from './matrix.js';
import funnel from './funnel.js';
import scale from './scale.js';
import bars from './bars.js';
import donut from './donut.js';
import area from './area.js';
import delegation from './delegation.js';
import pipeline from './pipeline.js';
import versus from './versus.js';
import myth from './myth.js';
import timeline from './timeline.js';
import steps from './steps.js';
import quote from './quote.js';
// 动效基础件的演示（基础件本身在 js/motion.js）
import mType from './motion/type.js';
import mWords from './motion/words.js';
import mPop from './motion/pop.js';
import mLight from './motion/light.js';
import mLine from './motion/line.js';
import mMorph from './motion/morph.js';
import mFlip from './motion/flip.js';
import mExit from './motion/exit.js';
import mWipe from './motion/wipe.js';
// 口播叠加：透明底，叠在实拍画面上（场景骨架是 engine 的 overlay()）
import oComing from './overlay/coming.js';
import oTitle from './overlay/title.js';
import oPunch from './overlay/punch.js';
import oCaption from './overlay/caption.js';
import oSwitch from './overlay/switch.js';
import oRow from './overlay/row.js';
import oOrbit from './overlay/orbit.js';
import oNetwork from './overlay/network.js';
import oReveal from './overlay/reveal.js';

export const graphics = [
  slider, toggles, matrix, funnel, scale, bars, area, donut, delegation, pipeline, versus, myth, timeline, steps, quote,
  mType, mWords, mPop, mLight, mLine, mMorph, mFlip, mExit, mWipe,
  oComing, oTitle, oPunch, oCaption, oSwitch, oRow, oOrbit, oNetwork, oReveal,
];

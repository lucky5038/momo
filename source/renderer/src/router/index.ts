import { createRouter, createWebHashHistory, type RouteRecordRaw } from 'vue-router'
import HomeView from '../views/HomeView.vue'
import AskView from '../views/AskView.vue'
import CrossFillPage from '../views/CrossFillPage.vue'
import SettingsView from '../views/SettingsView.vue'
import CleaningView from '../views/CleaningView.vue'
import TrainingView from '../views/TrainingView.vue'
import InstallView from '../views/InstallView.vue'
import SurveyView from '../views/SurveyView.vue'
import ModulePlaceholder from '../views/ModulePlaceholder.vue'

/** 用 hash 路由：生产态由 app.js 兜底返回 index.html，hash 不参与后端路由判断，
 *  以后换成 history 模式时也只需改这一行。 */
const routes: RouteRecordRaw[] = [
  { path: '/', name: 'home', component: HomeView },
  {
    path: '/install',
    name: 'install',
    component: InstallView,
    meta: { key: 'install', title: '易助安装', step: '02 安装' },
  },
  {
    path: '/run',
    name: 'run',
    component: CrossFillPage,
    meta: { key: 'run', title: '带值', step: '03 编码' },
  },
  {
    path: '/survey',
    name: 'survey',
    component: SurveyView,
    meta: { key: 'survey', title: '实施调研', step: '04 调研' },
  },
  {
    path: '/cleaning',
    name: 'cleaning',
    component: CleaningView,
    meta: { key: 'cleaning', title: '数据清洗与导入', step: '07 期初' },
  },
  {
    path: '/training',
    name: 'training',
    component: TrainingView,
    meta: { key: 'training', title: '培训', step: '05 培训' },
  },
  {
    path: '/diagnose',
    name: 'diagnose',
    component: ModulePlaceholder,
    meta: { key: 'diagnose', title: '上线检查（数据体检）', step: '09 检查' },
  },
  {
    path: '/ask',
    name: 'ask',
    component: AskView,
    meta: { key: 'ask', title: '问一句', desc: '只读检查，不改你的数据' }
  },  {
    path: '/settings',
    name: 'settings',
    component: SettingsView,
    meta: { key: 'settings', title: '系统设置' },
  },
  { path: '/:pathMatch(.*)*', redirect: '/' },
]

export const router = createRouter({
  history: createWebHashHistory(),
  routes,
})

<script setup lang="ts">
import { computed, ref } from 'vue'
import { SURVEY_BUY } from '../config/survey'

const mod = SURVEY_BUY
const active = ref(mod.steps[0].key)
const cur = computed(() => mod.steps.find((s) => s.key === active.value) || mod.steps[0])
const idx = computed(() => mod.steps.findIndex((s) => s.key === active.value))
</script>

<template>
  <section class="survey">
    <header class="head">
      <span class="kick">04 调研</span>
      <h2>{{ mod.name }}模块 · 照着点就能做</h2>
      <span class="hint">左选步骤，右边是完整操作说明</span>
    </header>

    <div class="chain">
      <span v-for="(c, i) in mod.chain" :key="c" class="cn">
        {{ c }}
        <i v-if="i < mod.chain.length - 1">→</i>
      </span>
    </div>

    <div class="body">
      <ol class="list">
        <li
          v-for="s in mod.steps"
          :key="s.key"
          :class="{ on: s.key === active }"
          @click="active = s.key"
        >
          <span class="no">{{ s.no }}</span>
          <span class="tt">{{ s.title }}</span>
        </li>
      </ol>

      <article class="detail">
        <div class="dtitle">
          <span class="dno">{{ cur.no }}</span>
          <h3>{{ cur.title }}</h3>
          <span class="pos">{{ idx + 1 }} / {{ mod.steps.length }}</span>
        </div>
        <p class="goal">{{ cur.goal }}</p>

        <div class="block">
          <h4>在哪儿点</h4>
          <p class="where">{{ cur.where }}</p>
        </div>

        <div class="block">
          <h4>照着点</h4>
          <ol class="acts">
            <li v-for="(a, i) in cur.actions" :key="i">
              <span class="an">{{ i + 1 }}</span>
              <span class="at">{{ a.text }}</span>
              <span v-if="a.field" class="af">{{ a.field }}</span>
            </li>
          </ol>
        </div>

        <div class="block">
          <h4>调研时要问清</h4>
          <p v-for="(q, i) in cur.ask" :key="i" class="ask">· {{ q }}</p>
        </div>

        <div v-if="cur.traps && cur.traps.length" class="block">
          <h4>坑</h4>
          <p v-for="(t, i) in cur.traps" :key="i" class="trap">· {{ t }}</p>
        </div>

        <div class="foot">
          <span v-if="cur.output" class="out">产出：{{ cur.output }}</span>
          <span v-if="cur.docs && cur.docs.length" class="docs">
            <em v-for="d in cur.docs" :key="d">{{ d }}</em>
          </span>
        </div>
      </article>
    </div>
  </section>
</template>

<style scoped>
.survey {
  padding: 14px 22px 10px;
  height: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.head {
  display: flex;
  align-items: baseline;
  gap: 12px;
  flex: none;
}
.kick {
  font-size: var(--fs-kicker);
  letter-spacing: 1.2px;
  color: var(--seal);
  font-weight: 600;
}
.head h2 {
  font-size: 19px;
  font-weight: 700;
  color: var(--ink);
  margin: 0;
}
.hint {
  font-size: 12px;
  color: var(--ink-3);
}
.chain {
  display: flex;
  align-items: center;
  gap: 4px;
  margin: 10px 0 12px;
  padding: 8px 12px;
  background: var(--paper-2);
  border: 1px solid var(--line-soft);
  border-radius: var(--r-sm);
  flex: none;
  overflow-x: auto;
}
.cn {
  font-size: 12.5px;
  color: var(--ink-2);
  white-space: nowrap;
}
.cn i {
  color: var(--ink-3);
  font-style: normal;
  margin-left: 6px;
  margin-right: 2px;
}
.body {
  display: grid;
  grid-template-columns: 198px 1fr;
  gap: 14px;
  flex: 1;
  min-height: 0;
}
.list {
  list-style: none;
  margin: 0;
  padding: 6px;
  border: 1px solid var(--line-soft);
  border-radius: var(--r-sm);
  background: var(--paper-2);
  overflow-y: auto;
}
.list li {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 7px 8px;
  border-radius: var(--r-xs);
  cursor: pointer;
  font-size: 13px;
  line-height: 1.5;
  color: var(--ink-2);
}
.list li:hover {
  background: var(--paper-3);
}
.list li.on {
  background: var(--seal-soft);
  color: var(--seal);
  font-weight: 600;
}
.no {
  flex: none;
  min-width: 16px;
  font-size: 11px;
  line-height: 1.7;
  color: var(--ink-3);
  font-variant-numeric: tabular-nums;
}
.tt {
  flex: 1;
}
.list li.on .no {
  color: var(--seal);
}
.detail {
  border: 1px solid var(--line-soft);
  border-radius: var(--r-sm);
  background: var(--paper);
  padding: 14px 16px;
  overflow-y: auto;
}
.dtitle {
  display: flex;
  align-items: baseline;
  gap: 10px;
}
.dno {
  font-size: 12px;
  color: var(--seal);
  font-weight: 700;
}
.dtitle h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: var(--ink);
}
.pos {
  margin-left: auto;
  font-size: 11.5px;
  color: var(--ink-3);
}
.goal {
  margin: 6px 0 12px;
  font-size: 13px;
  color: var(--ink-2);
}
.block {
  margin-bottom: 13px;
}
.block h4 {
  margin: 0 0 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--seal);
  letter-spacing: 0.4px;
}
.where {
  display: inline-block;
  padding: 5px 9px;
  border-radius: var(--r-xs);
  background: var(--paper-2);
  border: 1px solid var(--line-soft);
  font-size: 13px;
  color: var(--ink);
  font-weight: 600;
}
.acts {
  list-style: none;
  margin: 0;
  padding: 0;
}
.acts li {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 4px 0;
  font-size: 13px;
  color: var(--ink-2);
}
.an {
  flex: none;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--seal-soft);
  color: var(--seal);
  font-size: 11px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.at {
  flex: 1;
}
.af {
  flex: none;
  font-size: 11.5px;
  color: var(--ink-3);
  border: 1px dashed var(--line);
  border-radius: var(--r-xs);
  padding: 0 6px;
}
.ask,
.trap {
  margin: 3px 0;
  font-size: 12.5px;
  color: var(--ink-2);
  line-height: 1.7;
}
.trap {
  color: var(--warn);
}
.foot {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding-top: 10px;
  border-top: 1px dashed var(--line-soft);
}
.out {
  font-size: 12.5px;
  color: var(--ink-2);
}
.docs em {
  font-style: normal;
  font-size: 11.5px;
  color: var(--ink-3);
  border: 1px solid var(--line-soft);
  border-radius: 999px;
  padding: 1px 8px;
  margin-right: 5px;
}
</style>

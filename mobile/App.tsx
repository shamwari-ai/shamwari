import { StatusBar } from 'expo-status-bar';
import * as Clipboard from 'expo-clipboard';
import * as Crypto from 'expo-crypto';
import Constants from 'expo-constants';
import { getLocales } from 'expo-localization';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  AppState, FlatList, KeyboardAvoidingView, Linking, Modal, Pressable, SafeAreaView,
  ScrollView, Share, StyleSheet, Text, TextInput, View, useColorScheme,
} from 'react-native';
import { authConfig, createNativeSession } from './src/auth/native';
import { ChatController, type Item } from './src/chat/controller';
import { MarkdownView } from './src/chat/MarkdownView';
import { plainText } from './src/chat/markdown';
import { LANGUAGES, isLanguage, pickLanguage } from './src/i18n/strings';
import { composerPrimary, TABS, type TabId } from './src/lib/chrome';
import { createClient } from './src/lib/client';
import { msgText } from './src/lib/messages';
import { OFFICIAL_PLUGINS, togglePlugin } from './src/lib/plugins';
import { parseSkillMd, writeSkillMd } from './src/lib/skill';
import { PLATFORM_SKILLS, toggleSkill, type SkillRecord } from './src/lib/skills';
import {
  clearSkills, loadKey, loadLang, loadPluginsOn, loadQueue, loadSkills, loadSkillsOn,
  saveKey, saveLang, savePluginsOn, saveQueue, saveSkills, saveSkillsOn,
} from './src/lib/storage';
import { dark, layout, light } from './src/lib/theme';
import type { Answer, Language } from './src/lib/types';

const apiBase = (Constants.expoConfig?.extra?.apiBaseUrl as string | undefined) ?? 'https://api.shamwari.ai';
/** About five lines: the composer grows with the question, then scrolls. */
const COMPOSER_MAX = 120;

export default function App() {
  const t = useColorScheme() === 'dark' ? dark : light;
  const s = useMemo(() => styles(t), [t]);
  const [keyDraft, setKeyDraft] = useState('');
  const [draft, setDraft] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [lang, setLang] = useState<Language>(() => pickLanguage(getLocales().map((l) => l.languageTag)));
  const [tab, setTab] = useState<TabId>('chat');
  const [sheet, setSheet] = useState(false);
  const [listening, setListening] = useState(false);
  const [skills, setSkills] = useState<SkillRecord[]>([]);
  const [skillsOn, setSkillsOn] = useState<string[]>([]);
  const [pluginsOn, setPluginsOn] = useState<string[]>([]);
  const [skillName, setSkillName] = useState('');
  const [skillDescription, setSkillDescription] = useState('');
  const [skillBody, setSkillBody] = useState('');
  const { strings: str, needsNativeReview } = LANGUAGES[lang];
  const list = useRef<FlatList<Item>>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const skillsRef = useRef(skills);
  const skillsOnRef = useRef(skillsOn);
  skillsRef.current = skills;
  skillsOnRef.current = skillsOn;

  // Every decision (the queue, retry, holding questions, sign-out) lives in ChatController, which
  // test/controller.test.ts drives without a phone. This file draws what it says.
  // useRef, not useMemo: React may drop and recompute a memo, and two controllers would send the same queue twice.
  const ref = useRef<ChatController | null>(null);
  ref.current ??= (() => {
    const session = createNativeSession(authConfig(Constants.expoConfig?.extra));
    let controller!: ChatController;
    const client = createClient({
      baseUrl: apiBase,
      // The signed-in session first, the pasted developer key as the fallback (Expo Go, testing).
      // getAccessToken THROWS when WorkOS is unreachable: the client treats that as offline, not signed out.
      getKey: async () => (await session.getAccessToken()) ?? controller.devKey(),
      onUnauthorized: () => session.renewAfterRejection(),
    });
    controller = new ChatController({
      ask: (req, opts) => client.ask(req, opts),
      session,
      store: { loadKey, saveKey, loadQueue, saveQueue },
      skills: {
        onIds: () => skillsOnRef.current,
        list: async () => skillsRef.current,
        clear: async () => {
          skillsRef.current = [];
          skillsOnRef.current = [];
          setSkills([]);
          setSkillsOn([]);
          setPluginsOn([]);
          await clearSkills();
        },
      },
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      newId: () => Crypto.randomUUID(),
      now: () => Date.now(),
    });
    return controller;
  })();
  const ctl = ref.current;
  const { items, status, signedIn, hasKey, showSettings, busy } = useSyncExternalStore(ctl.subscribe, ctl.getState);

  useEffect(() => {
    void ctl.start();
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') ctl.foreground(); });
    return () => { sub.remove(); ctl.dispose(); };
  }, [ctl]);

  // The language is a preference: a failed read must never stop the key and queue from loading.
  useEffect(() => {
    loadLang().catch(() => null).then((l) => { if (isLanguage(l)) setLang(l); });
  }, []);
  useEffect(() => {
    void Promise.all([loadSkills(), loadSkillsOn(), loadPluginsOn()]).then(([k, on, p]) => {
      setSkills(k); setSkillsOn(on); setPluginsOn(p);
    }).catch(() => undefined);
  }, []);
  useEffect(() => () => { if (copiedTimer.current) clearTimeout(copiedTimer.current); }, []);

  const scrollToLatest = () => {
    if (items.length) list.current?.scrollToEnd({ animated: true });
  };
  useEffect(() => { scrollToLatest(); }, [items]);

  const shareText = (a: Answer) => {
    const from = a.citations.map((c) => (c.heading ? `${c.heading}, ${c.title}` : c.title)).join('\n');
    return [plainText(a.text), from].filter(Boolean).join('\n\n');
  };

  const copyAnswer = (id: string, a: Answer) => {
    void Clipboard.setStringAsync(plainText(a.text)).then(() => {
      setCopiedId(id);
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopiedId(null), 1500);
    }).catch(() => undefined);
  };

  const shareAnswer = (a: Answer) => {
    const text = shareText(a);
    void Share.share({ message: text, title: 'Shamwari' }).catch(() => {
      void Clipboard.setStringAsync(text).catch(() => undefined);
    });
  };

  const persistSkills = (next: SkillRecord[], on: string[]) => {
    setSkills(next); setSkillsOn(on);
    void saveSkills(next).catch(() => undefined);
    void saveSkillsOn(on).catch(() => undefined);
  };

  const addPersonalSkill = () => {
    const md = writeSkillMd({ name: skillName.trim().toLowerCase(), description: skillDescription.trim(), body: skillBody });
    if (!parseSkillMd(md).ok) return;
    const now = Date.now();
    const rec: SkillRecord = { id: Crypto.randomUUID(), source: 'personal', scope: 'personal', skillMd: md, createdAt: now, updatedAt: now };
    persistSkills([...skills, rec], skillsOn);
    setSkillName(''); setSkillDescription(''); setSkillBody('');
  };

  const sendDraft = () => {
    if (ctl.send(draft)) setDraft('');
  };

  const primary = composerPrimary({ busy, draft });
  const allSkills = [...PLATFORM_SKILLS, ...skills];
  const personalOn = skillsOn.some((id) => allSkills.find((k) => k.id === id)?.scope === 'personal');

  const render = ({ item }: { item: Item }) => {
    if (item.kind === 'q') return <View style={[s.bubble, s.mine]}><Text selectable style={s.mineText}>{item.text}{item.pending ? `  ·  ${str.waiting}` : ''}</Text></View>;
    if (item.kind === 'note') return <View style={s.note}><Text style={s.noteText} accessibilityRole="alert">{msgText(str, item.msg)}</Text></View>;
    const a = item.answer;
    return (
      <View style={[s.bubble, s.theirs]} accessibilityLiveRegion="polite">
        <MarkdownView text={a.text} theme={t} />
        {a.inferencePath === 'extractive' || a.degraded ? <Text style={s.meta}>{str.closestSource}</Text> : null}
        {a.truncated ? <Text style={s.meta}>{str.shortened}</Text> : null}
        {a.citations.map((c, i) => (
          <Pressable key={i} disabled={!c.url} onPress={() => c.url && void Linking.openURL(c.url)} accessibilityRole={c.url ? 'link' : 'text'} style={s.cite}>
            <Text style={s.citeTitle}>[{i + 1}] {[c.title, c.heading].filter(Boolean).join(' - ')}</Text>
            <Text style={s.meta}>{[c.authority, c.effective_from].filter(Boolean).join(' · ')}</Text>
          </Pressable>
        ))}
        {!a.grounded && !a.citations.length ? <Text style={s.meta}>{str.noSources}</Text> : null}
        <View style={s.actions}>
          <Pressable onPress={() => copyAnswer(item.id, a)} accessibilityRole="button" accessibilityLabel={copiedId === item.id ? str.copied : str.copyAnswer} style={s.action}>
            <Text style={s.link}>{copiedId === item.id ? str.copied : str.copyAnswer}</Text>
          </Pressable>
          <Pressable onPress={() => shareAnswer(a)} accessibilityRole="button" accessibilityLabel={str.shareAnswer} style={s.action}>
            <Text style={s.link}>{str.shareAnswer}</Text>
          </Pressable>
        </View>
      </View>
    );
  };

  const tabTitle = { chat: str.tabChat, projects: str.tabProjects, code: str.tabCode, artifacts: str.tabArtifacts };

  return (
    <SafeAreaView style={s.root}>
      <StatusBar style="auto" />
      {/* Expo SDK 59 is edge-to-edge on Android, so the window no longer resizes for the keyboard.
          padding on both platforms keeps the composer above it. */}
      <KeyboardAvoidingView style={s.root} behavior="padding">
        <View style={s.bar}>
          <Text style={s.title}>Shamwari</Text>
          <Pressable onPress={() => ctl.setShowSettings(!showSettings)} accessibilityRole="button" accessibilityLabel={str.settings}><Text style={s.link}>{str.settings}</Text></Pressable>
        </View>
        {showSettings ? (
          <View style={s.panel}>
            <Text style={s.text}>{str.language}</Text>
            <View style={s.langRow}>
              {(Object.keys(LANGUAGES) as Language[]).map((l) => (
                <Pressable key={l} style={[s.langBtn, l === lang && s.langOn]} accessibilityRole="button" accessibilityState={{ selected: l === lang }}
                  onPress={() => { setLang(l); void saveLang(l).catch(() => undefined); }}>
                  <Text style={l === lang ? s.btnText : s.link}>{LANGUAGES[l].label}</Text>
                </Pressable>
              ))}
            </View>
            {signedIn ? (
              <>
                <Text style={s.text}>{str.signedIn}</Text>
                <Pressable onPress={() => void ctl.signOut()} accessibilityRole="button" accessibilityLabel={str.signOut}>
                  <Text style={s.link}>{str.signOut}</Text>
                </Pressable>
              </>
            ) : (
              <Pressable style={s.btn} onPress={() => void ctl.signIn()} accessibilityRole="button">
                <Text style={s.btnText}>{str.authMukoko}</Text>
              </Pressable>
            )}
            <Text style={s.text}>{str.authDevTitle}</Text>
            <Text style={s.meta}>{hasKey ? str.keySaved : str.noKeyYet}</Text>
            <TextInput style={s.input} value={keyDraft} onChangeText={setKeyDraft} placeholder={str.keyPlaceholder} placeholderTextColor={t.muted} autoCapitalize="none" autoCorrect={false} secureTextEntry />
            <Pressable style={s.btn} onPress={() => { ctl.saveDevKey(keyDraft); setKeyDraft(''); }} accessibilityRole="button">
              <Text style={s.btnText}>{str.save}</Text>
            </Pressable>
            {hasKey ? (
              <Pressable onPress={() => ctl.removeDevKey()} accessibilityRole="button" accessibilityLabel={str.authDevClear}>
                <Text style={s.link}>{str.authDevClear}</Text>
              </Pressable>
            ) : null}
            <Text style={s.meta}>{str.cloudNotice}</Text>
            <Text style={s.meta}>{str.footer}</Text>
          </View>
        ) : null}
        {needsNativeReview ? <View style={s.note}><Text style={s.meta}>{str.reviewNote}</Text></View> : null}
        {status ? <View style={s.note}><Text style={s.noteText} accessibilityRole="alert">{msgText(str, status)}</Text></View> : null}
        {tab === 'chat' ? (
          <FlatList ref={list} style={s.list} contentContainerStyle={{ padding: layout.md, gap: layout.sm }} data={items} keyExtractor={(i) => i.id} renderItem={render}
            keyboardShouldPersistTaps="handled" onContentSizeChange={scrollToLatest}
            ListEmptyComponent={<Text style={s.meta}>{str.tagline}</Text>} />
        ) : (
          <View style={s.emptyTab}>
            <Text style={s.text}>{tabTitle[tab]}</Text>
            <Text style={s.meta}>{tab === 'projects' ? str.emptyProjects : tab === 'code' ? str.emptyCode : str.emptyArtifacts}</Text>
          </View>
        )}
        {tab === 'chat' && skillsOn.length ? (
          <Text style={s.skillNote}>{personalOn ? str.skillsOnPersonal : str.skillsOn.replace('{n}', String(skillsOn.length))}</Text>
        ) : null}
        {listening ? <Text style={s.skillNote}>{str.listening}</Text> : null}
        {tab === 'chat' ? (
          <View style={s.composerWrap}>
            <View style={s.composer}>
              <Pressable style={s.round} onPress={() => setSheet(true)} accessibilityRole="button" accessibilityLabel={str.plusMenu}>
                <Text style={s.roundText}>+</Text>
              </Pressable>
              <TextInput
                style={[s.input, s.composerInput]}
                value={draft}
                onChangeText={setDraft}
                placeholder={str.replyPlaceholder}
                placeholderTextColor={t.muted}
                multiline
                scrollEnabled
                textAlignVertical="top"
                editable={hasKey || signedIn}
              />
              <Pressable
                style={s.round}
                onPressIn={() => setListening(true)}
                onPressOut={() => setListening(false)}
                accessibilityRole="button"
                accessibilityLabel={str.holdToTalk}
              >
                <Text style={s.roundText}>🎤</Text>
              </Pressable>
              <Pressable
                style={s.voice}
                onPress={() => { if (primary === 'stop') ctl.stop(); else if (primary === 'send') sendDraft(); }}
                disabled={primary === 'send' && !hasKey && !signedIn}
                accessibilityRole="button"
                accessibilityLabel={primary === 'stop' ? str.stop : primary === 'send' ? str.send : str.voiceNote}
              >
                <Text style={s.voiceText}>{primary === 'stop' ? '■' : primary === 'send' ? '↑' : '▮▮'}</Text>
              </Pressable>
            </View>
          </View>
        ) : null}
        <View style={s.tabBar} accessibilityRole="tablist">
          {TABS.map((id) => (
            <Pressable
              key={id}
              style={[s.tab, tab === id && s.tabOn]}
              onPress={() => setTab(id)}
              accessibilityRole="tab"
              accessibilityState={{ selected: tab === id }}
              accessibilityLabel={tabTitle[id]}
            >
              <Text style={tab === id ? s.tabOnText : s.tabText}>{tabTitle[id]}</Text>
            </Pressable>
          ))}
        </View>
      </KeyboardAvoidingView>
      <Modal visible={sheet} animationType="slide" transparent onRequestClose={() => setSheet(false)}>
        <View style={s.sheetScrim}>
          <View style={s.sheet}>
            <View style={s.bar}>
              <Text style={s.title}>{str.plusMenu}</Text>
              <Pressable onPress={() => setSheet(false)} accessibilityRole="button" accessibilityLabel={str.close}><Text style={s.link}>{str.close}</Text></Pressable>
            </View>
            <ScrollView contentContainerStyle={{ gap: layout.sm, padding: layout.md }}>
              <Text style={s.meta}>{str.attachHint}</Text>
              <Text style={s.text}>{str.skills}</Text>
              {!PLATFORM_SKILLS.length ? <Text style={s.meta}>{str.noPlatformSkills}</Text> : null}
              {allSkills.map((k) => {
                const parsed = parseSkillMd(k.skillMd);
                const on = skillsOn.includes(k.id);
                return (
                  <Pressable key={k.id} style={[s.row, on && s.rowOn]} onPress={() => persistSkills(skills, toggleSkill(skillsOn, k.id))}
                    accessibilityRole="switch" accessibilityState={{ checked: on }}>
                    <Text style={s.text}>{parsed.ok ? parsed.skill.name : k.id}</Text>
                    <Text style={s.meta}>{k.scope === 'personal' ? str.skillPersonal : str.skillPlatform}</Text>
                  </Pressable>
                );
              })}
              <Text style={s.text}>{str.addSkill}</Text>
              <TextInput style={s.input} value={skillName} onChangeText={setSkillName} placeholder={str.skillName} placeholderTextColor={t.muted} autoCapitalize="none" />
              <TextInput style={s.input} value={skillDescription} onChangeText={setSkillDescription} placeholder={str.skillDescription} placeholderTextColor={t.muted} />
              <TextInput style={[s.input, { minHeight: 80 }]} value={skillBody} onChangeText={setSkillBody} placeholder={str.skillInstructions} placeholderTextColor={t.muted} multiline />
              <Pressable style={s.btn} onPress={addPersonalSkill} accessibilityRole="button"><Text style={s.btnText}>{str.save}</Text></Pressable>
              <Text style={s.text}>{str.plugins}</Text>
              {OFFICIAL_PLUGINS.map((p) => {
                const on = pluginsOn.includes(p.id);
                return (
                  <Pressable key={p.id} style={[s.row, on && s.rowOn]} onPress={() => {
                    const next = togglePlugin(pluginsOn, p.id);
                    setPluginsOn(next);
                    void savePluginsOn(next).catch(() => undefined);
                  }} accessibilityRole="switch" accessibilityState={{ checked: on }}>
                    <Text style={s.text}>{p.name}</Text>
                    <Text style={s.meta}>{p.oauth ? str.oauthNeeded : p.url}</Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = (t: typeof light | typeof dark) => StyleSheet.create({
  root: { flex: 1, backgroundColor: t.base }, list: { flex: 1 },
  bar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: layout.md },
  title: { color: t.text, fontSize: layout.title, fontWeight: '600' }, link: { color: t.brand, fontSize: layout.body, paddingVertical: layout.sm },
  panel: { margin: layout.md, padding: layout.md, gap: layout.sm, borderRadius: layout.radiusCard, backgroundColor: t.surface },
  bubble: { padding: layout.md, borderRadius: layout.radiusMd, maxWidth: '92%', gap: layout.gap },
  mine: { alignSelf: 'flex-end', backgroundColor: t.brand }, mineText: { color: t.onBrand, fontSize: layout.body },
  theirs: { alignSelf: 'flex-start', backgroundColor: t.sodaliteContainer },
  text: { color: t.onSodaliteContainer, fontSize: layout.body, lineHeight: layout.bodyLine },
  meta: { color: t.muted, fontSize: layout.small }, cite: { paddingVertical: layout.gap, minHeight: layout.touch, justifyContent: 'center' },
  citeTitle: { color: t.brand, fontSize: layout.small },
  note: { padding: layout.md, borderRadius: layout.radiusCard, backgroundColor: t.container }, noteText: { color: t.warn, fontSize: layout.body },
  composerWrap: { paddingHorizontal: layout.md, paddingTop: layout.sm },
  composer: {
    flexDirection: 'row', gap: layout.sm, padding: layout.sm, alignItems: 'flex-end',
    backgroundColor: t.surface, borderRadius: layout.radiusFull,
  },
  input: { backgroundColor: t.surface, color: t.text, borderRadius: layout.radiusMd, padding: layout.md, fontSize: layout.body, minHeight: layout.field },
  composerInput: { flex: 1, maxHeight: COMPOSER_MAX, backgroundColor: 'transparent' },
  btn: { backgroundColor: t.brand, borderRadius: layout.radiusFull, paddingHorizontal: layout.controlX, minHeight: layout.touch, justifyContent: 'center' },
  round: { width: layout.touch, height: layout.touch, borderRadius: layout.radiusFull, alignItems: 'center', justifyContent: 'center', backgroundColor: t.container },
  roundText: { color: t.text, fontSize: layout.heading },
  voice: { width: layout.touch, height: layout.touch, borderRadius: layout.radiusFull, alignItems: 'center', justifyContent: 'center', backgroundColor: t.brand },
  voiceText: { color: t.onBrand, fontSize: layout.body, fontWeight: '700' },
  langRow: { flexDirection: 'row', gap: layout.sm, flexWrap: 'wrap' },
  langBtn: { borderRadius: layout.radiusFull, paddingHorizontal: layout.chipX, minHeight: layout.touch, justifyContent: 'center', borderWidth: 1, borderColor: t.container },
  langOn: { backgroundColor: t.brand, borderColor: t.brand },
  btnText: { color: t.onBrand, fontSize: layout.body, fontWeight: '600' },
  actions: { flexDirection: 'row', gap: layout.md, flexWrap: 'wrap' },
  action: { minHeight: layout.touch, justifyContent: 'center' },
  tabBar: {
    flexDirection: 'row', margin: layout.md, padding: layout.xs, gap: layout.xs,
    backgroundColor: t.surface, borderRadius: layout.radiusFull,
  },
  tab: { flex: 1, minHeight: layout.touch, borderRadius: layout.radiusFull, alignItems: 'center', justifyContent: 'center' },
  tabOn: { backgroundColor: t.brand },
  tabText: { color: t.muted, fontSize: layout.small, fontWeight: '600' },
  tabOnText: { color: t.onBrand, fontSize: layout.small, fontWeight: '600' },
  emptyTab: { flex: 1, padding: layout.md, gap: layout.sm },
  skillNote: { color: t.muted, fontSize: layout.small, paddingHorizontal: layout.md, paddingBottom: layout.xs },
  sheetScrim: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: { maxHeight: '80%', backgroundColor: t.base, borderTopLeftRadius: layout.radiusCard, borderTopRightRadius: layout.radiusCard },
  row: { padding: layout.md, borderRadius: layout.radiusMd, backgroundColor: t.surface, gap: layout.xs },
  rowOn: { backgroundColor: t.sodaliteContainer },
});

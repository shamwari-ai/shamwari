import { StatusBar } from 'expo-status-bar';
import * as Clipboard from 'expo-clipboard';
import * as Crypto from 'expo-crypto';
import Constants from 'expo-constants';
import { getLocales } from 'expo-localization';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  AppState, FlatList, KeyboardAvoidingView, Linking, Pressable, SafeAreaView,
  Share, StyleSheet, Text, TextInput, View, useColorScheme,
} from 'react-native';
import { authConfig, createNativeSession } from './src/auth/native';
import { ChatController, type Item } from './src/chat/controller';
import { MarkdownView } from './src/chat/MarkdownView';
import { plainText } from './src/chat/markdown';
import { LANGUAGES, isLanguage, pickLanguage } from './src/i18n/strings';
import { createClient } from './src/lib/client';
import { msgText } from './src/lib/messages';
import { loadKey, loadLang, loadQueue, saveKey, saveLang, saveQueue } from './src/lib/storage';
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
  const { strings: str, needsNativeReview } = LANGUAGES[lang];
  const list = useRef<FlatList<Item>>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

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
        <FlatList ref={list} style={s.list} contentContainerStyle={{ padding: layout.md, gap: layout.sm }} data={items} keyExtractor={(i) => i.id} renderItem={render}
          keyboardShouldPersistTaps="handled" onContentSizeChange={scrollToLatest}
          ListEmptyComponent={<Text style={s.meta}>{str.tagline}</Text>} />
        <View style={s.composer}>
          <TextInput
            style={[s.input, s.composerInput]}
            value={draft}
            onChangeText={setDraft}
            placeholder={str.placeholder}
            placeholderTextColor={t.muted}
            multiline
            scrollEnabled
            textAlignVertical="top"
            editable={hasKey || signedIn}
          />
          {busy ? (
            <Pressable style={s.stopBtn} onPress={() => ctl.stop()} accessibilityRole="button" accessibilityLabel={str.stop}>
              <Text style={s.link}>{str.stop}</Text>
            </Pressable>
          ) : null}
          <Pressable style={s.btn} onPress={() => { if (ctl.send(draft)) setDraft(''); }} disabled={!hasKey && !signedIn} accessibilityRole="button" accessibilityLabel={str.send}><Text style={s.btnText}>{str.send}</Text></Pressable>
        </View>
      </KeyboardAvoidingView>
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
  composer: { flexDirection: 'row', gap: layout.sm, padding: layout.md, alignItems: 'flex-end' },
  input: { backgroundColor: t.surface, color: t.text, borderRadius: layout.radiusMd, padding: layout.md, fontSize: layout.body, minHeight: layout.field },
  composerInput: { flex: 1, maxHeight: COMPOSER_MAX },
  btn: { backgroundColor: t.brand, borderRadius: layout.radiusFull, paddingHorizontal: layout.controlX, minHeight: layout.touch, justifyContent: 'center' },
  stopBtn: { borderRadius: layout.radiusFull, paddingHorizontal: layout.chipX, minHeight: layout.touch, justifyContent: 'center', borderWidth: 1, borderColor: t.container },
  langRow: { flexDirection: 'row', gap: layout.sm, flexWrap: 'wrap' },
  langBtn: { borderRadius: layout.radiusFull, paddingHorizontal: layout.chipX, minHeight: layout.touch, justifyContent: 'center', borderWidth: 1, borderColor: t.container },
  langOn: { backgroundColor: t.brand, borderColor: t.brand },
  btnText: { color: t.onBrand, fontSize: layout.body, fontWeight: '600' },
  actions: { flexDirection: 'row', gap: layout.md, flexWrap: 'wrap' },
  action: { minHeight: layout.touch, justifyContent: 'center' },
});

import { Linking, StyleSheet, Text, View } from 'react-native';
import { layout, type Theme } from '../lib/theme';
import { parseMarkdown, type Block, type Inline } from './markdown';

function InlineRun({ kids, style, link }: { kids: Inline[]; style: object; link: string }) {
  return (
    <>
      {kids.map((k, i) => {
        if (k.t === 'text') return <Text key={i} style={style}>{k.v}</Text>;
        if (k.t === 'br') return <Text key={i}>{'\n'}</Text>;
        if (k.t === 'code') return <Text key={i} style={[style, s.code]}>{k.kids.map((c) => (c.t === 'text' ? c.v : '')).join('')}</Text>;
        if (k.t === 'strong') return <InlineRun key={i} kids={k.kids} style={[style, s.strong]} link={link} />;
        if (k.t === 'em') return <InlineRun key={i} kids={k.kids} style={[style, s.em]} link={link} />;
        if (k.t === 'del') return <InlineRun key={i} kids={k.kids} style={[style, s.del]} link={link} />;
        if (k.t === 'a') {
          return (
            <Text key={i} style={[style, { color: link }]} onPress={() => void Linking.openURL(k.href)} accessibilityRole="link">
              <InlineRun kids={k.kids} style={[style, { color: link }]} link={link} />
            </Text>
          );
        }
        return null;
      })}
    </>
  );
}

function BlockView({ block, theme }: { block: Block; theme: Theme }) {
  const text = { color: theme.onSodaliteContainer, fontSize: layout.body, lineHeight: layout.bodyLine };
  if (block.t === 'p') {
    return (
      <Text selectable style={text}>
        <InlineRun kids={block.kids} style={text} link={theme.brand} />
      </Text>
    );
  }
  if (block.t === 'h') {
    const size = block.level <= 1 ? layout.heading : block.level === 2 ? layout.title : layout.body;
    const hs = { ...text, fontSize: size, fontWeight: '700' as const };
    return (
      <Text selectable style={hs}>
        <InlineRun kids={block.kids} style={hs} link={theme.brand} />
      </Text>
    );
  }
  if (block.t === 'quote') {
    return (
      <View style={[s.quote, { borderLeftColor: theme.brand }]}>
        <Text selectable style={text}>
          <InlineRun kids={block.kids} style={text} link={theme.brand} />
        </Text>
      </View>
    );
  }
  if (block.t === 'ul' || block.t === 'ol') {
    return (
      <View style={s.list}>
        {block.items.map((item, i) => (
          <Text key={i} selectable style={text}>
            {block.t === 'ol' ? `${i + 1}. ` : '• '}
            <InlineRun kids={item} style={text} link={theme.brand} />
          </Text>
        ))}
      </View>
    );
  }
  if (block.t === 'pre') {
    return (
      <View style={[s.pre, { backgroundColor: theme.container }]}>
        <Text selectable style={[text, s.mono]}>{block.v}</Text>
      </View>
    );
  }
  if (block.t === 'table') {
    return (
      <View style={s.list}>
        {block.rows.map((row, i) => (
          <Text key={i} selectable style={text}>
            {row.map((cell, j) => (
              <Text key={j}>
                {j ? ' · ' : ''}
                <InlineRun kids={cell} style={text} link={theme.brand} />
              </Text>
            ))}
          </Text>
        ))}
      </View>
    );
  }
  return <View style={[s.hr, { backgroundColor: theme.muted }]} />;
}

/** Assistant answers, drawn as Markdown with selectable text. */
export function MarkdownView({ text, theme }: { text: string; theme: Theme }) {
  const blocks = parseMarkdown(text);
  return (
    <View style={s.wrap}>
      {blocks.map((b, i) => (
        <BlockView key={i} block={b} theme={theme} />
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { gap: layout.sm },
  strong: { fontWeight: '700' },
  em: { fontStyle: 'italic' },
  del: { textDecorationLine: 'line-through' },
  code: { fontFamily: 'monospace' },
  mono: { fontFamily: 'monospace', fontSize: layout.small, lineHeight: layout.smallLine },
  quote: { borderLeftWidth: 3, paddingLeft: layout.sm },
  list: { gap: layout.xs },
  pre: { padding: layout.sm, borderRadius: layout.radiusSm },
  hr: { height: StyleSheet.hairlineWidth, marginVertical: layout.xs },
});

import React from 'react';
import { AbsoluteFill, Img, OffthreadVideo, continueRender, delayRender } from 'remotion';
import { AVATAR_PLACEHOLDER } from '../utils/avatarFallback';
import { buildFontFaceCss } from '../fontPresets';
import { ChatAnnotationBubble, ChatMessageBubble } from '../components/chat/SharedChatBubbles';
import {
  SNAPSHOT_FPS,
  SNAPSHOT_HEIGHT_MARKER,
  SNAPSHOT_VIDEO_EXT_RE,
  type SnapshotCompositionProps,
  type SnapshotSubtitleItem,
} from './types';

// 1x1 transparent PNG data URL used to recover <Img> delayRender handles when a local image is missing.
const TRANSPARENT_PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const SNAPSHOT_SCOPED_CSS = `
#pomchat-snapshot-root, #pomchat-snapshot-root * { box-sizing: border-box; }
#pomchat-snapshot-root img { max-width: 100%; }
`;

const SnapshotImg: React.FC<{
  src: string;
  alt: string;
  style?: React.CSSProperties;
  fallbackSrc?: string;
  onLoad?: () => void;
}> = ({ src, alt, style, fallbackSrc, onLoad }) => {
  const [failedSrc, setFailedSrc] = React.useState<string | null>(null);
  const effectiveSrc = !src ? (fallbackSrc || TRANSPARENT_PIXEL) : failedSrc === src ? (fallbackSrc || TRANSPARENT_PIXEL) : src;
  return (
    <Img
      key={effectiveSrc}
      src={effectiveSrc}
      alt={alt}
      style={style}
      maxRetries={0}
      delayRenderTimeoutInMilliseconds={15000}
      onLoad={onLoad}
      onError={() => {
        if (src && failedSrc !== src) setFailedSrc(src);
      }}
    />
  );
};

const waitForImages = async (root: HTMLElement): Promise<void> => {
  const images = Array.from(root.querySelectorAll('img'));
  await Promise.all(images.map((image) => new Promise<void>((resolve) => {
    if (image.complete && image.naturalWidth > 0) {
      resolve();
      return;
    }
    const done = () => {
      image.removeEventListener('load', done);
      image.removeEventListener('error', done);
      resolve();
    };
    image.addEventListener('load', done, { once: true });
    image.addEventListener('error', done, { once: true });
  })));
};

const nextFrame = () => new Promise<void>((resolve) => {
  requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
});

export const BubbleSnapshotComposition: React.FC<SnapshotCompositionProps> = (props) => {
  const {
    mode,
    canvasWidth,
    canvasHeight,
    snapshotWidth,
    snapshotHeight,
    exportScale,
    contentWidth,
    subtitles,
    speakers,
    chatLayout,
    fontPresets,
    backgroundImageSrc,
    backgroundMode,
    backgroundColor,
    backgroundImageSizing,
    tileAlign,
    backgroundBlur,
    backgroundBrightness,
    sidePadding,
    bubbleWidthPercent,
    fallbackBackgroundColor,
  } = props;

  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const fontFaceCss = React.useMemo(() => buildFontFaceCss(fontPresets), [fontPresets]);
  const snapshotChatLayout = React.useMemo(() => ({
    ...chatLayout,
    bubbleMaxWidthPercent: bubbleWidthPercent,
  }), [chatLayout, bubbleWidthPercent]);

  // Desktop BubbleSnapshotModal rules (src/components/BubbleSnapshotModal.tsx):
  const snapshotBackgroundColor = backgroundMode === 'transparent'
    ? 'transparent'
    : backgroundMode === 'solid'
      ? backgroundColor
      : fallbackBackgroundColor;
  const usesImageBackground = backgroundMode !== 'transparent' && backgroundMode !== 'solid' && Boolean(backgroundImageSrc);
  const usesTileBackground = usesImageBackground && backgroundImageSizing === 'tile';
  const effectiveBackgroundBlur = usesImageBackground ? backgroundBlur : 0;
  const effectiveBackgroundBrightness = usesImageBackground ? backgroundBrightness : 1;

  // Wait for fonts, background image and DOM images, then (measure pass only) report the
  // natural snapshot height through console.log so the worker can size the final PNG.
  React.useEffect(() => {
    const handle = delayRender('Waiting for bubble snapshot assets');
    let released = false;
    let cancelled = false;
    const release = () => {
      if (released) return;
      released = true;
      continueRender(handle);
    };
    (async () => {
      try {
        const fonts = (document as any).fonts;
        if (fonts?.ready) {
          try { await fonts.ready; } catch { /* ignore */ }
        }
        if (fonts?.load && fontPresets) {
          await Promise.all(Object.values(fontPresets).map(async (preset: any) => {
            if (!preset?.family) return;
            try {
              await Promise.all([
                fonts.load(`16px "${preset.family}"`),
                fonts.load(`700 16px "${preset.family}"`),
              ]);
            } catch {
              // Missing / invalid font files fall back to the CJK fallback stack.
            }
          }));
        }
        if (backgroundImageSrc) {
          await new Promise<void>((resolve) => {
            const image = new Image();
            image.onload = () => resolve();
            image.onerror = () => resolve();
            image.src = backgroundImageSrc;
          });
        }
        if (rootRef.current) {
          await waitForImages(rootRef.current);
        }
        await nextFrame();
        if (!cancelled && mode === 'measure' && rootRef.current) {
          const rect = rootRef.current.getBoundingClientRect();
          const height = Math.max(1, Math.ceil(rect.height || rootRef.current.offsetHeight || 0));
          console.log(`${SNAPSHOT_HEIGHT_MARKER}${height}`);
          // Give the CDP console event a moment to reach the worker before the screenshot resolves.
          await new Promise((resolve) => setTimeout(resolve, 60));
        }
      } catch (error) {
        console.error('Bubble snapshot asset preload failed:', error);
      } finally {
        release();
      }
    })();
    return () => {
      cancelled = true;
      release();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, backgroundImageSrc, subtitles, exportScale, snapshotWidth]);

  const renderInlineImage = React.useCallback(({ src, alt, key, style }: { src: string; alt: string; key?: string; style: React.CSSProperties }) => (
    <SnapshotImg key={key || src} src={src} alt={alt} style={style} />
  ), []);

  const renderAvatar = React.useCallback((
    speaker: any,
    style: React.CSSProperties,
    currentTime = 0,
  ) => {
    if (!speaker?.avatar) {
      return null;
    }
    const src = String(speaker.avatar);
    const bubbleScale = chatLayout?.bubbleScale ?? 1.5;
    const borderWidth = speaker.style?.avatarBorderWidth != null
      ? Math.round(parseFloat(String(speaker.style.avatarBorderWidth)) * bubbleScale)
      : Math.max(2, Math.round(4 * bubbleScale));
    const borderColor = speaker.style?.avatarBorderColor || '#ffffff';
    const avatarStyle: React.CSSProperties = {
      ...style,
      boxSizing: 'border-box',
      border: `${borderWidth}px solid ${borderColor}`,
      backgroundColor: borderColor,
      display: 'block',
      borderRadius: style.borderRadius ?? '999px',
      objectFit: 'cover',
    };
    if (SNAPSHOT_VIDEO_EXT_RE.test(src)) {
      // Desktop SnapshotAvatar seeks <video> to currentTime (subtitle.start + 1s).
      const trimBefore = Math.max(0, Math.round(currentTime * SNAPSHOT_FPS));
      return (
        <OffthreadVideo
          src={src}
          muted
          trimBefore={trimBefore}
          style={avatarStyle}
        />
      );
    }
    return <SnapshotImg src={src} alt={speaker.name || ''} style={avatarStyle} fallbackSrc={AVATAR_PLACEHOLDER} />;
  }, [chatLayout?.bubbleScale]);

  const renderSnapshotBubble = React.useCallback((subtitle: SnapshotSubtitleItem, index: number) => {
    const speaker: any = speakers[subtitle.speakerId];
    if (!speaker) {
      return null;
    }
    const prevSpeakerId = index > 0 ? subtitles[index - 1]?.speakerId : undefined;
    const nextSpeakerId = index < subtitles.length - 1 ? subtitles[index + 1]?.speakerId : undefined;
    const item = {
      key: subtitle.key,
      start: subtitle.start,
      end: subtitle.end,
      text: subtitle.text,
      speakerId: subtitle.speakerId,
    };
    const bubbleCurrentTime = subtitle.start + 1;

    if (speaker.type === 'annotation') {
      return (
        <div key={`snapshot-annotation-${subtitle.key}`} style={{ width: '100%' }}>
          <ChatAnnotationBubble
            item={item}
            speaker={speaker}
            currentTime={bubbleCurrentTime}
            layoutScale={1}
            chatLayout={snapshotChatLayout}
            renderInlineImage={renderInlineImage}
            renderBubble={({ outerStyle, contentStyle, children }: any) => (
              <div style={outerStyle}>
                <div style={contentStyle}>{children}</div>
              </div>
            )}
          />
        </div>
      );
    }

    return (
      <div
        key={`snapshot-message-${subtitle.key}`}
        style={{
          display: 'flex',
          justifyContent: speaker.side === 'right' ? 'flex-end' : 'flex-start',
          width: '100%',
        }}
      >
        <ChatMessageBubble
          item={item}
          speaker={speaker}
          currentTime={bubbleCurrentTime}
          canvasWidth={contentWidth}
          layoutScale={1}
          chatLayout={snapshotChatLayout}
          prevSpeakerId={prevSpeakerId}
          nextSpeakerId={nextSpeakerId}
          isLatestVisible={index === subtitles.length - 1}
          renderInlineImage={renderInlineImage}
          renderAvatar={({ style }: any) => renderAvatar(speaker, style, bubbleCurrentTime)}
          renderBubble={({ outerStyle, contentStyle, children }: any) => (
            <div style={outerStyle}>
              <div style={contentStyle}>{children}</div>
            </div>
          )}
        />
      </div>
    );
  }, [contentWidth, renderAvatar, renderInlineImage, snapshotChatLayout, speakers, subtitles]);

  const baseWrapperStyle: React.CSSProperties = {
    width: `${snapshotWidth}px`,
    position: 'relative',
    overflow: 'hidden',
    backgroundColor: snapshotBackgroundColor,
    paddingTop: '28px',
    paddingBottom: '28px',
    paddingLeft: `${sidePadding}px`,
    paddingRight: `${sidePadding}px`,
    boxSizing: 'border-box',
    ...(mode === 'render'
      ? {
          height: `${snapshotHeight}px`,
          transform: `scale(${exportScale})`,
          transformOrigin: 'top left',
        }
      : {}),
  };

  const backgroundLayer = usesImageBackground ? (
    <div style={{ position: 'absolute', inset: 0, overflow: 'hidden' }}>
      <div
        style={{
          position: 'absolute',
          inset: effectiveBackgroundBlur ? '-12px' : '0',
          backgroundImage: `url("${backgroundImageSrc}")`,
          backgroundRepeat: usesTileBackground ? 'repeat' : 'repeat-y',
          backgroundPositionX: usesTileBackground ? tileAlign : 'center',
          backgroundPositionY: 'top',
          backgroundSize: usesTileBackground ? undefined : '100% auto',
          filter: `blur(${effectiveBackgroundBlur}px) brightness(${effectiveBackgroundBrightness})`,
          transform: effectiveBackgroundBlur ? 'scale(1.03)' : undefined,
        }}
      />
    </div>
  ) : null;

  const content = (
    <div style={{ position: 'relative', zIndex: 1, display: 'flex', flexDirection: 'column' }}>
      {subtitles.map((subtitle, index) => renderSnapshotBubble(subtitle, index))}
    </div>
  );

  return (
    <>
      <style>{`${SNAPSHOT_SCOPED_CSS}\n${fontFaceCss}`}</style>
      <AbsoluteFill style={{ backgroundColor: 'transparent', overflow: 'hidden' }}>
        <div
          id="pomchat-snapshot-root"
          style={{
            position: 'relative',
            width: `${canvasWidth}px`,
            height: `${canvasHeight}px`,
            overflow: mode === 'measure' ? 'visible' : 'hidden',
            backgroundColor: 'transparent',
          }}
        >
          {mode === 'measure' ? (
            <div ref={rootRef} style={baseWrapperStyle}>
              {backgroundLayer}
              {content}
            </div>
          ) : (
            <div
              ref={rootRef}
              style={{
                ...baseWrapperStyle,
              }}
            >
              {backgroundLayer}
              {content}
            </div>
          )}
        </div>
      </AbsoluteFill>
    </>
  );
};

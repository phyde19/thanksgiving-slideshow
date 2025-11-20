import { SyntheticEvent, useEffect, useMemo, useRef, useState } from 'react';

type SlideImage = {
  id: string;
  src: string;
  filename: string;
};

type Slide = {
  id: string;
  title: string;
  images: SlideImage[];
};

type ImageMeta = {
  width: number;
  height: number;
  aspect: number;
};

type LayoutCandidate = {
  id: string;
  score: number;
  positions: Record<
    string,
    {
      x: number;
      y: number;
      width: number;
      height: number;
    }
  >;
  order: string[];
};

type ContainerSize = { width: number; height: number };

const modules = import.meta.glob('./slides/**/*.{png,jpg,jpeg,svg,gif,webp,PNG}', {
  eager: true,
});

const desiredOrder = [
  'family',
  'friends',
  'hobbies/longboarding',
  'hobbies/music',
  'hobbies/programming',
];

const GAP = 14;
const MAX_PERMUTATIONS = 720; // cap for safety (6!)
const CHOICE_STORAGE_KEY = 'thanksgiving-layout-choice';

function buildSlides(): Slide[] {
  const collection = new Map<string, SlideImage[]>();

  for (const [path, mod] of Object.entries(modules)) {
    const cleanPath = path.replace('./slides/', '');
    const parts = cleanPath.split('/');
    const filename = parts.pop() ?? '';
    const slideId = parts.join('/');
    if (!slideId) continue;
    const entry = collection.get(slideId) ?? [];
    entry.push({ id: cleanPath, src: (mod as { default: string }).default, filename });
    collection.set(slideId, entry);
  }

  const slides: Slide[] = [];
  for (const target of desiredOrder) {
    const images = collection.get(target);
    if (images) {
      slides.push({ id: target, title: target, images });
      collection.delete(target);
    }
  }

  const leftovers = Array.from(collection.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  for (const [id, images] of leftovers) {
    slides.push({ id, title: id, images });
  }

  return slides;
}

function permute<T>(list: T[]): T[][] {
  if (list.length === 0) return [[]];
  const res: T[][] = [];
  const used = new Array(list.length).fill(false);
  const current: T[] = [];

  const backtrack = () => {
    if (res.length >= MAX_PERMUTATIONS) return;
    if (current.length === list.length) {
      res.push([...current]);
      return;
    }
    for (let i = 0; i < list.length; i++) {
      if (used[i]) continue;
      used[i] = true;
      current.push(list[i]);
      backtrack();
      current.pop();
      used[i] = false;
    }
  };

  backtrack();
  return res;
}

function computeRowLayout(
  order: { id: string; aspect: number }[],
  container: ContainerSize,
  targetHeight: number,
): LayoutCandidate {
  const rows: { items: { id: string; aspect: number }[]; height: number }[] = [];
  let current: { id: string; aspect: number }[] = [];
  let aspectSum = 0;

  const pushRow = () => {
    if (!current.length) return;
    const totalAspect = current.reduce((sum, item) => sum + item.aspect, 0);
    const height = Math.max(
      40,
      Math.min(
        targetHeight * 1.4,
        (container.width - GAP * (current.length - 1)) / (totalAspect || 1),
      ),
    );
    rows.push({ items: current, height });
    current = [];
    aspectSum = 0;
  };

  for (const item of order) {
    current.push(item);
    aspectSum += item.aspect;
    const projectedWidth = aspectSum * targetHeight + GAP * (current.length - 1);
    if (projectedWidth >= container.width && current.length > 0) {
      pushRow();
    }
  }

  if (current.length) {
    pushRow();
  }

  const gapTotal = GAP * Math.max(rows.length - 1, 0);
  const rawHeight = rows.reduce((sum, row) => sum + row.height, 0) + gapTotal;
  const scale = rawHeight > container.height ? container.height / rawHeight : 1;

  const positions: LayoutCandidate['positions'] = {};
  let y = 0;
  let wastedWidth = 0;

  for (const row of rows) {
    const rowHeight = row.height * scale;
    const rowGap = GAP * scale;
    const totalAspect = row.items.reduce((sum, item) => sum + item.aspect, 0);
    let x = 0;
    let rowWidth = 0;

    row.items.forEach((item, idx) => {
      const width = rowHeight * item.aspect;
      positions[item.id] = { x, y, width, height: rowHeight };
      x += width + (idx < row.items.length - 1 ? rowGap : 0);
      rowWidth += width + (idx < row.items.length - 1 ? rowGap : 0);
    });

    wastedWidth += Math.max(0, container.width - rowWidth);
    y += rowHeight + rowGap;
  }

  const usedArea = Object.values(positions).reduce(
    (sum, box) => sum + box.width * box.height,
    0,
  );
  const containerArea = container.width * container.height || 1;
  const fillRatio = usedArea / containerArea;
  const heightFill = rawHeight === 0 ? 0 : Math.min(rawHeight * scale, container.height) / container.height;
  const wastePenalty = rows.length ? wastedWidth / (container.width * rows.length) : 0;
  const score = fillRatio - wastePenalty * 0.03 - Math.abs(1 - heightFill) * 0.02;

  return {
    id: 'candidate',
    score,
    positions,
    order: order.map((o) => o.id),
  };
}

function bestLayoutForOrder(
  order: { id: string; aspect: number }[],
  container: ContainerSize,
  permIndex: number,
): LayoutCandidate[] {
  const maxRows = Math.min(order.length, 4);
  const results: LayoutCandidate[] = [];

  for (let rows = 1; rows <= Math.max(1, maxRows); rows++) {
    const targetHeight = container.height / rows;
    const attempt = computeRowLayout(order, container, targetHeight);
    results.push({
      ...attempt,
      id: `perm-${permIndex}-rows-${rows}`,
    });
  }

  const rotatedContainer: ContainerSize = { width: container.height, height: container.width };
  const rotatedOrder = order.map((o) => ({ id: o.id, aspect: 1 / (o.aspect || 1) }));

  for (let cols = 1; cols <= Math.max(1, maxRows); cols++) {
    const targetHeight = rotatedContainer.height / cols;
    const attempt = computeRowLayout(rotatedOrder, rotatedContainer, targetHeight);

    const mappedPositions: LayoutCandidate['positions'] = {};
    Object.entries(attempt.positions).forEach(([id, pos]) => {
      mappedPositions[id] = {
        x: pos.y,
        y: pos.x,
        width: pos.height,
        height: pos.width,
      };
    });

    results.push({
      ...attempt,
      id: `perm-${permIndex}-cols-${cols}`,
      positions: mappedPositions,
    });
  }

  return results;
}

function buildLayoutCandidates(
  items: { id: string; aspect: number }[],
  container: ContainerSize,
): LayoutCandidate[] {
  if (!items.length) return [];
  const permutations = permute(items);
  const candidates = permutations.flatMap((order, idx) =>
    bestLayoutForOrder(order, container, idx),
  );
  return candidates.sort((a, b) => b.score - a.score);
}

export default function App() {
  const slides = useMemo(() => buildSlides(), []);
  const [index, setIndex] = useState(0);
  const [imageMeta, setImageMeta] = useState<Record<string, Record<string, ImageMeta>>>({});
  const [containerSize, setContainerSize] = useState<ContainerSize>({ width: 0, height: 0 });
  const [layoutOptions, setLayoutOptions] = useState<Record<string, LayoutCandidate[]>>({});
  const [layoutChoice, setLayoutChoice] = useState<Record<string, number>>(() => {
    try {
      const raw = localStorage.getItem(CHOICE_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as Record<string, number>) : {};
    } catch {
      return {};
    }
  });
  const [lightbox, setLightbox] = useState<{ slideId: string; image: SlideImage } | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);

  const currentSlide = slides[index];

  useEffect(() => {
    const node = stageRef.current;
    if (!node) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      setContainerSize({
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      });
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (lightbox) {
        if (e.key === 'Escape') {
          setLightbox(null);
        }
        return;
      }
      if (e.key === 'ArrowRight') {
        setIndex((prev) => (prev + 1) % slides.length);
      } else if (e.key === 'ArrowLeft') {
        setIndex((prev) => (prev - 1 + slides.length) % slides.length);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [slides.length, lightbox]);

  useEffect(() => {
    if (!containerSize.width || !containerSize.height) return;
    const nextLayouts: Record<string, LayoutCandidate[]> = {};

    slides.forEach((slide) => {
      const metaForSlide = imageMeta[slide.id];
      if (!metaForSlide) return;
      const items = slide.images
        .map((img) => {
          const m = metaForSlide[img.id];
          if (!m) return null;
          return { id: img.id, aspect: m.aspect };
        })
        .filter(Boolean) as { id: string; aspect: number }[];

      if (items.length !== slide.images.length) return;
      nextLayouts[slide.id] = buildLayoutCandidates(items, containerSize);
    });

    setLayoutOptions(nextLayouts);
  }, [containerSize, imageMeta, slides]);

  useEffect(() => {
    const options = layoutOptions[currentSlide?.id];
    if (!options || !options.length || !currentSlide) return;
    setLayoutChoice((prev) => {
      const currentIdx = prev[currentSlide.id] ?? 0;
      const nextIdx = Math.min(currentIdx, options.length - 1);
      if (currentIdx === nextIdx) return prev;
      return { ...prev, [currentSlide.id]: nextIdx };
    });
  }, [currentSlide, layoutOptions]);

  useEffect(() => {
    try {
      localStorage.setItem(CHOICE_STORAGE_KEY, JSON.stringify(layoutChoice));
    } catch {
      // ignore persistence failures
    }
  }, [layoutChoice]);

  const handleImageLoad =
    (slideId: string, imageId: string) => (e: SyntheticEvent<HTMLImageElement>) => {
      const naturalWidth = e.currentTarget.naturalWidth || 320;
      const naturalHeight = e.currentTarget.naturalHeight || 220;
      setImageMeta((prev) => {
        const slide = prev[slideId] ?? {};
        return {
          ...prev,
          [slideId]: {
            ...slide,
            [imageId]: {
              width: naturalWidth,
              height: naturalHeight,
              aspect: naturalWidth / (naturalHeight || 1),
            },
          },
        };
      });
    };

  const goTo = (nextIndex: number) => {
    setIndex(() => (nextIndex + slides.length) % slides.length);
  };

  const cycleLayout = (delta: number) => {
    if (!currentSlide) return;
    const options = layoutOptions[currentSlide.id] ?? [];
    if (!options.length) return;
    const currentIdx = layoutChoice[currentSlide.id] ?? 0;
    const nextIdx = (currentIdx + delta + options.length) % options.length;
    setLayoutChoice((prev) => ({ ...prev, [currentSlide.id]: nextIdx }));
  };

  if (!currentSlide) {
    return null;
  }

  const options = layoutOptions[currentSlide.id] ?? [];
  const selectedLayout =
    options[Math.min(layoutChoice[currentSlide.id] ?? 0, Math.max(options.length - 1, 0))];

  const bounds = (() => {
    if (!selectedLayout) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
    const values = Object.values(selectedLayout.positions);
    if (!values.length) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
    return values.reduce(
      (acc, pos) => ({
        minX: Math.min(acc.minX, pos.x),
        minY: Math.min(acc.minY, pos.y),
        maxX: Math.max(acc.maxX, pos.x + pos.width),
        maxY: Math.max(acc.maxY, pos.y + pos.height),
      }),
      { minX: Number.POSITIVE_INFINITY, minY: Number.POSITIVE_INFINITY, maxX: 0, maxY: 0 },
    );
  })();

  const layoutWidth = bounds.maxX - bounds.minX;
  const layoutHeight = bounds.maxY - bounds.minY;
  const offsetX =
    containerSize.width > 0 && layoutWidth > 0
      ? (containerSize.width - layoutWidth) / 2 - bounds.minX
      : 0;
  const offsetY =
    containerSize.height > 0 && layoutHeight > 0
      ? (containerSize.height - layoutHeight) / 2 - bounds.minY
      : 0;

  return (
    <div className="page">
      <div className="chrome">
        <button
          className="nav"
          onClick={() => goTo(index - 1)}
          aria-label="Previous slide"
          type="button"
        >
          ‹
        </button>
        <div className="title">{currentSlide.title}</div>
        <button
          className="nav"
          onClick={() => goTo(index + 1)}
          aria-label="Next slide"
          type="button"
        >
          ›
        </button>
      </div>

      <div className="stage" ref={stageRef}>
        {selectedLayout ? (
          currentSlide.images.map((img) => {
            const pos = selectedLayout.positions[img.id];
            if (!pos) return null;
            const style = {
              width: pos.width,
              height: pos.height,
              transform: `translate(${pos.x + offsetX}px, ${pos.y + offsetY}px)`,
            };
            return (
              <div
                key={img.id}
                className="photo"
                style={style}
                onClick={() => setLightbox({ slideId: currentSlide.id, image: img })}
              >
                <img src={img.src} alt={img.filename} onLoad={handleImageLoad(currentSlide.id, img.id)} />
              </div>
            );
          })
        ) : (
          <div className="layout-wait">Loading arrangement…</div>
        )}

        <div className="preload" aria-hidden>
          {currentSlide.images.map((img) => (
            <img key={img.id} src={img.src} alt="" onLoad={handleImageLoad(currentSlide.id, img.id)} />
          ))}
        </div>

        {options.length > 1 && (
          <div className="layout-switcher">
            <button type="button" onClick={() => cycleLayout(-1)} aria-label="Previous arrangement">
              ‹
            </button>
            <span>
              {Math.min((layoutChoice[currentSlide.id] ?? 0) + 1, options.length)}/{options.length}
            </span>
            <button type="button" onClick={() => cycleLayout(1)} aria-label="Next arrangement">
              ›
            </button>
          </div>
        )}
      </div>

      <div className="dots">
        {slides.map((slide, i) => (
          <button
            key={slide.id}
            className={`dot ${i === index ? 'current' : ''}`}
            type="button"
            aria-label={slide.title}
            onClick={() => goTo(i)}
          />
        ))}
      </div>

      {lightbox && (
        <Lightbox
          close={() => setLightbox(null)}
          image={lightbox.image}
          meta={imageMeta[lightbox.slideId]?.[lightbox.image.id]}
        />
      )}
    </div>
  );
}

function Lightbox({
  image,
  meta,
  close,
}: {
  image: SlideImage;
  meta?: ImageMeta;
  close: () => void;
}) {
  const aspect = meta?.aspect ?? 1;
  const baseWidth = meta?.width ?? 1200;
  const baseHeight = meta?.height ?? baseWidth / aspect;
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1920;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 1080;
  const maxW = vw * 0.9;
  const maxH = vh * 0.9;
  const scale = Math.min(maxW / baseWidth, maxH / baseHeight, 1);
  const displayWidth = baseWidth * scale;
  const displayHeight = baseHeight * scale;

  return (
    <div className="lightbox" role="dialog" aria-modal="true" onClick={close}>
      <div className="lightbox-backdrop" />
      <div className="lightbox-body" onClick={(e) => e.stopPropagation()}>
        <button className="lightbox-close" type="button" aria-label="Close" onClick={close}>
          ×
        </button>
        <div className="lightbox-frame" style={{ width: displayWidth, height: displayHeight }}>
          <img src={image.src} alt={image.filename} />
        </div>
      </div>
    </div>
  );
}

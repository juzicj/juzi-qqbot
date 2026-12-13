import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { animate, inView, useMotionValueEvent, useReducedMotion, useScroll } from 'motion/react'

/* ============ 叶子：纯常量与纯函数 ============ */

/** 统一入场缓动：cubic-bezier(0.22, 1, 0.36, 1) */
export const EASE: [number, number, number, number] = [0.22, 1, 0.36, 1]

/** 入场时长（规范 300–500ms） */
export const REVEAL_DURATION = 0.42

/** 入场起始位移 */
export const REVEAL_OFFSET = 16

/** 表格逐条错峰步长 */
export const STAGGER_STEP = 0.055

/** 区块序列落位步长 */
export const SEQUENCE_STEP = 0.08

/** 区块序列落位起始位移 */
export const SEQUENCE_OFFSET = 24

/** 数字上数时长（对外 API 统一用毫秒，交给库之前再换算成秒） */
export const COUNT_DURATION = 1100


/** cubic-bezier 的求值函数：给 recharts 这类只接受函数的动画库用，保证与 --ease 同一套缓动 */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number) {
  const cx = 3 * x1
  const bx = 3 * (x2 - x1) - cx
  const ax = 1 - cx - bx
  const cy = 3 * y1
  const by = 3 * (y2 - y1) - cy
  const ay = 1 - cy - by
  const sampleX = (t: number) => ((ax * t + bx) * t + cx) * t
  const sampleY = (t: number) => ((ay * t + by) * t + cy) * t
  const sampleDerivX = (t: number) => (3 * ax * t + 2 * bx) * t + cx
  return (x: number) => {
    if (x <= 0) return 0
    if (x >= 1) return 1
    let t = x
    for (let i = 0; i < 8; i++) {
      const dx = sampleX(t) - x
      if (Math.abs(dx) < 1e-5) break
      const d = sampleDerivX(t)
      if (Math.abs(d) < 1e-6) break
      t -= dx / d
    }
    return sampleY(t)
  }
}

/** 系统是否要求减少动态效果 */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** 入场编排的错峰延迟：style={delay(120)} */
export function delay(ms: number): CSSProperties {
  return { '--d': ms + 'ms' } as CSSProperties
}

/** 逐条入场的序号：style={staggerIndex(3)} */
export function staggerIndex(index: number): CSSProperties {
  return { '--i': index } as CSSProperties
}

/** 读出行内 --d 的错峰延迟，换算成秒 */
export function readDelaySeconds(el: HTMLElement): number {
  const raw = el.style.getPropertyValue('--d').trim()
  if (!raw) return 0
  const ms = raw.endsWith('ms') ? Number.parseFloat(raw) : Number.parseFloat(raw) * 1000
  return Number.isFinite(ms) ? ms / 1000 : 0
}

/** 把 '¥86,400' / '5 天' 拆成 前缀 / 数字 / 后缀，数字用来上数 */
export function parseMetric(raw: string): { prefix: string; num: number; suffix: string } {
  const matched = /^([^0-9]*)([0-9][0-9,]*)(.*)$/.exec(raw)
  if (!matched) {
    return { prefix: '', num: 0, suffix: raw }
  }
  return { prefix: matched[1], num: Number(matched[2].replace(/,/g, '')), suffix: matched[3] }
}

export function formatCount(num: number, prefix = '', suffix = ''): string {
  return prefix + Math.round(num).toLocaleString('en-US') + suffix
}

/* ============ 协调：把叶子与 Motion 库编排在一起 ============ */

/** 数字上数：从 0 缓出到目标值，进入视口才触发 */
export function useCountUp(target: number, prefix = '', suffix = '', duration = COUNT_DURATION) {
  const ref = useRef<HTMLSpanElement | null>(null)
  const reduced = useReducedMotion()

  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (reduced) {
      el.textContent = formatCount(target, prefix, suffix)
      return
    }

    let started = false
    const stop = inView(
      el,
      () => {
        if (started) return
        started = true
        animate(0, target, {
          duration: duration / 1000,
          ease: EASE,
          onUpdate: (value) => {
            el.textContent = formatCount(value, prefix, suffix)
          },
        })
      },
      { amount: 0.35 }
    )

    return () => stop()
  }, [target, prefix, suffix, duration, reduced])

  return ref
}

/** 页面滚动进度 0~1（Motion 的 scrollYProgress） */
export function useScrollProgress() {
  const { scrollYProgress } = useScroll()
  return scrollYProgress
}

/** 是否已经滚动过某个距离（导航栏变实底） */
export function useScrolledPast(offset: number): boolean {
  const [past, setPast] = useState(false)
  const { scrollY } = useScroll()

  useMotionValueEvent(scrollY, 'change', (value) => setPast(value > offset))

  useEffect(() => {
    setPast(scrollY.get() > offset)
  }, [offset, scrollY])

  return past
}

/**
 * 回到顶部按钮的显示阈值：滚动超过「可滚动高度 × 40%」，
 * 可滚动高度太小时至少 120px，避免按钮一出现就常驻。
 */
export function useShowBackToTop(): boolean {
  const [show, setShow] = useState(false)
  const { scrollY } = useScroll()

  const beyond = (value: number) => {
    const root = document.documentElement
    const scrollable = Math.max(0, root.scrollHeight - window.innerHeight)
    return value > Math.max(120, scrollable * 0.4)
  }

  useMotionValueEvent(scrollY, 'change', (value) => setShow(beyond(value)))

  useEffect(() => {
    setShow(beyond(scrollY.get()))
  }, [scrollY])

  return show
}

/**
 * 全页动效编排（引擎：Motion 库）
 * - [data-reveal] 进入视口淡入上移（按 --d 错峰），只触发一次
 * - [data-stagger] 进入视口后逐行错峰滑入
 * Motion 的 inView 负责「刚好进入视口」；滚动兜底负责补上快速滚动时被跳过的元素，
 * 保证任何滚动位置都不会有元素卡在 opacity: 0。
 */

/* ================= 分层跟随（视差感） ================= */

/**
 * 让标了 data-parallax="<速度>" 的层随滚动以不同速率移动：
 * 元素中心越偏离视口中心，移动越多；速度越大走得越快，幅度封顶 ±40px。
 * 位移写进 --px 变量，由 CSS 的 transform 统一合成，和入场动画互不干扰。
 */
export function useParallaxScope(): void {
  const reduced = useReducedMotion()

  useEffect(() => {
    if (reduced) return

    type Layer = { el: HTMLElement; speed: number; cur: number }
    const layers: Layer[] = []

    const collect = () => {
      document.querySelectorAll<HTMLElement>('[data-parallax]').forEach((el) => {
        if (layers.some((l) => l.el === el)) return
        const speed = Number.parseFloat(el.getAttribute('data-parallax') || '0') || 0
        if (!speed) return
        layers.push({ el, speed, cur: 0 })
      })
    }

    let frame = 0
    let running = false

    const tick = () => {
      let moving = false
      const vh = window.innerHeight
      for (const layer of layers) {
        const rect = layer.el.getBoundingClientRect()
        if (rect.bottom < -300 || rect.top > vh + 300) continue
        const distance = rect.top + rect.height / 2 - vh / 2
        const target = Math.max(-40, Math.min(40, -distance * layer.speed))
        layer.cur += (target - layer.cur) * 0.16
        if (Math.abs(target - layer.cur) > 0.1) moving = true
        layer.el.style.setProperty('--px', layer.cur.toFixed(2) + 'px')
      }
      if (moving) {
        frame = requestAnimationFrame(tick)
      } else {
        running = false
      }
    }

    const onScroll = () => {
      if (running) return
      running = true
      frame = requestAnimationFrame(tick)
    }

    collect()
    const mutation = new MutationObserver(() => {
      collect()
      onScroll()
    })
    mutation.observe(document.body, { childList: true, subtree: true })

    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    onScroll()

    return () => {
      mutation.disconnect()
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [reduced])
}
export function useRevealScope(): void {
  const reduced = useReducedMotion()

  useEffect(() => {
    const observed = new WeakSet<HTMLElement>()
    const played = new WeakSet<HTMLElement>()
    const animatedCells = new WeakSet<HTMLElement>()
    const stops: Array<() => void> = []
    let frame = 0

    /** 动画收尾：交回 class 与 transform，让 hover 上浮继续生效 */
    const settle = (el: HTMLElement) => {
      el.classList.add('done')
      el.style.removeProperty('transform')
      // Motion 收尾时还会写一次 transform:none，下一帧再清掉，
      // 否则行内样式会压住 .motion-lift:hover 的上浮。
      requestAnimationFrame(() => el.style.removeProperty('transform'))
    }

    const playReveal = (el: HTMLElement) => {
      if (reduced) {
        settle(el)
        return
      }
      const controls = animate(el, { opacity: [0, 1], '--rise': [REVEAL_OFFSET + 'px', '0px'] }, {
        duration: REVEAL_DURATION,
        delay: readDelaySeconds(el),
        ease: EASE,
      })
      const finish = () => settle(el)
      controls.then(finish, finish)
    }

    /** 逐行点亮：只动还没点亮的单元格，翻页 / 换标签新增的行也能跟着进来 */
    const lightRows = (container: HTMLElement) => {
      const rows = Array.from(container.querySelectorAll<HTMLElement>('tbody tr'))
      rows.forEach((row, index) => {
        const cells = Array.from(row.children) as HTMLElement[]
        cells.forEach((cell) => {
          if (animatedCells.has(cell)) return
          animatedCells.add(cell)
          if (reduced) {
            cell.style.opacity = '1'
            return
          }
          const controls = animate(cell, { opacity: [0, 1], '--rise': ['10px', '0px'] }, {
            duration: 0.5,
            delay: index * STAGGER_STEP,
            ease: EASE,
          })
          const finish = () => settle(cell)
          controls.then(finish, finish)
        })
      })
    }

    const playRows = (container: HTMLElement) => {
      container.classList.add('staggered')
      lightRows(container)
    }

    /** 区块序列：容器里的内容按顺序落位（子元素自己动） */
    const lightSequence = (container: HTMLElement) => {
      const items = Array.from(container.children) as HTMLElement[]
      items.forEach((item, index) => {
        if (animatedCells.has(item)) return
        animatedCells.add(item)
        if (reduced) {
          item.style.opacity = '1'
          return
        }
        const controls = animate(item, { opacity: [0, 1], '--rise': [SEQUENCE_OFFSET + 'px', '0px'] }, {
          duration: 0.55,
          delay: index * SEQUENCE_STEP,
          ease: EASE,
        })
        const finish = () => settle(item)
        controls.then(finish, finish)
      })
    }

    const play = (el: HTMLElement) => {
      if (played.has(el)) return
      played.add(el)
      if (el.hasAttribute('data-stagger')) playRows(el)
      else if (el.hasAttribute('data-sequence')) lightSequence(el)
      else playReveal(el)
    }

    const collect = () => {
      document.querySelectorAll<HTMLElement>('[data-reveal],[data-stagger],[data-sequence]').forEach((el) => {
        if (observed.has(el)) return
        observed.add(el)
        stops.push(inView(el, () => play(el), { margin: '0px 0px -40px 0px', amount: 0 }))
      })
    }

    const sweep = () => {
      frame = 0
      const limit = window.innerHeight - 40
      document.querySelectorAll<HTMLElement>('[data-reveal],[data-stagger],[data-sequence]').forEach((el) => {
        if (played.has(el)) return
        if (el.getBoundingClientRect().bottom < limit) play(el)
      })
    }

    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(sweep)
    }

    collect()
    sweep()

    const mutation = new MutationObserver(() => {
      collect()
      // 翻页 / 换标签后新增的行也要点亮，否则会停在 opacity: 0
      document.querySelectorAll<HTMLElement>('[data-stagger]').forEach((container) => {
        lightRows(container)
      })
      document.querySelectorAll<HTMLElement>('[data-sequence]').forEach((container) => {
        lightSequence(container)
      })
      onScroll()
    })
    mutation.observe(document.body, { childList: true, subtree: true })

    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)

    return () => {
      stops.forEach((stop) => stop())
      mutation.disconnect()
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [reduced])
}

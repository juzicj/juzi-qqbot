import { useEffect, useRef, useState, type CSSProperties } from 'react'

export const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false
  }
  return window.matchMedia(REDUCED_MOTION_QUERY).matches
}

/** 入场编排的错峰延迟：style={delay(120)} */
export function delay(ms: number): CSSProperties {
  return { '--d': ms + 'ms' } as CSSProperties
}

/** 逐条入场的序号：style={staggerIndex(3)} */
export function staggerIndex(index: number): CSSProperties {
  return { '--i': index } as CSSProperties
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

/** 数字从 0 数上来（缓出，约 1 秒），进入视口才触发 */
export function useCountUp(target: number, prefix = '', suffix = '', duration = 1100) {
  const ref = useRef<HTMLSpanElement | null>(null)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (prefersReducedMotion() || typeof IntersectionObserver === 'undefined') return

    let frame = 0
    let started = false
    const run = () => {
      if (started) return
      started = true
      const from = performance.now()
      const step = (now: number) => {
        const progress = Math.min((now - from) / duration, 1)
        const eased = 1 - Math.pow(1 - progress, 3)
        el.textContent = formatCount(target * eased, prefix, suffix)
        if (progress < 1) frame = requestAnimationFrame(step)
      }
      frame = requestAnimationFrame(step)
    }

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return
          observer.disconnect()
          run()
        })
      },
      { threshold: 0.35 }
    )
    observer.observe(el)

    return () => {
      observer.disconnect()
      if (frame) cancelAnimationFrame(frame)
    }
  }, [target, prefix, suffix, duration])

  return ref
}

/** 页面滚动进度 0~1 */
export function useScrollProgress(): number {
  const [progress, setProgress] = useState(0)

  useEffect(() => {
    let frame = 0
    const update = () => {
      frame = 0
      const root = document.documentElement
      const max = root.scrollHeight - window.innerHeight
      setProgress(max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0)
    }
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update)
    }
    update()
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    return () => {
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [])

  return progress
}

/** 是否已经滚动过某个距离（导航栏变实底 / 回到顶部按钮） */
export function useScrolledPast(offset: number): boolean {
  const [past, setPast] = useState(false)

  useEffect(() => {
    let frame = 0
    const update = () => {
      frame = 0
      setPast(window.scrollY > offset)
    }
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update)
    }
    update()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', onScroll)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [offset])

  return past
}

/**
 * 回到顶部按钮的显示阈值：滚动超过「可滚动高度 × 40%」，
 * 可滚动高度太小时至少 120px，避免按钮一出现就常驻。
 */
export function useShowBackToTop(): boolean {
  const [show, setShow] = useState(false)

  useEffect(() => {
    let frame = 0
    const update = () => {
      frame = 0
      const root = document.documentElement
      const scrollable = Math.max(0, root.scrollHeight - window.innerHeight)
      const threshold = Math.max(120, scrollable * 0.4)
      setShow(window.scrollY > threshold)
    }
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update)
    }
    update()
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    return () => {
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [])

  return show
}
/**
 * 全页动效编排：
 * - [data-reveal] 进入视口淡入上移（按 --d 错峰），只触发一次
 * - [data-stagger] 进入视口后给容器加 .staggered，行按 --i 逐条滑入
 * 观察器只负责「刚好进入视口」；滚动扫描负责补上快速滚动时被跳过的元素，
 * 保证任何滚动位置都不会有元素卡在 opacity: 0。
 */
export function useRevealScope(): void {
  useEffect(() => {
    const revealables = () => document.querySelectorAll<HTMLElement>('[data-reveal]')
    const staggerables = () => document.querySelectorAll<HTMLElement>('[data-stagger]')

    if (prefersReducedMotion() || typeof IntersectionObserver === 'undefined') {
      revealables().forEach((el) => el.classList.add('done'))
      staggerables().forEach((el) => el.classList.add('staggered'))
      return
    }

    const pending = new Set<HTMLElement>()
    let frame = 0

    const reveal = (el: HTMLElement) => {
      if (!pending.has(el)) return
      pending.delete(el)

      if (el.hasAttribute('data-stagger')) {
        el.classList.add('staggered')
        return
      }

      el.classList.add('in')
      const onEnd = (event: AnimationEvent) => {
        if (event.target !== el) return
        el.classList.remove('in')
        el.classList.add('done')
        el.removeEventListener('animationend', onEnd)
      }
      el.addEventListener('animationend', onEnd)
      // 兜底：元素若被隐藏（display:none），动画不会触发，2.5 秒后直接落到终态
      window.setTimeout(() => {
        if (el.classList.contains('in') && !el.classList.contains('done')) {
          el.classList.remove('in')
          el.classList.add('done')
        }
      }, 2500)
    }

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) reveal(entry.target as HTMLElement)
        })
      },
      { threshold: 0, rootMargin: '0px 0px -40px 0px' }
    )

    // 快速滚动（或者程序化跳转）可能整块跳过某个元素，这里按位置兜底
    const sweep = () => {
      frame = 0
      const limit = window.innerHeight - 40
      pending.forEach((el) => {
        if (el.getBoundingClientRect().bottom < limit) reveal(el)
      })
    }

    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(sweep)
    }

    const collect = () => {
      document.querySelectorAll<HTMLElement>('[data-reveal],[data-stagger]').forEach((el) => {
        if (el.classList.contains('done') || el.classList.contains('staggered')) return
        if (pending.has(el)) return
        pending.add(el)
        observer.observe(el)
      })
    }

    collect()
    sweep()

    const mutation = new MutationObserver(() => {
      collect()
      sweep()
    })
    mutation.observe(document.body, { childList: true, subtree: true })

    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)

    return () => {
      observer.disconnect()
      mutation.disconnect()
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [])
}

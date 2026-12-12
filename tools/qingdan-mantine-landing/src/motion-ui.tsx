import { IconArrowUp } from '@tabler/icons-react'
import type { CSSProperties } from 'react'
import { formatCount, prefersReducedMotion, useCountUp, useScrollProgress, useShowBackToTop } from './motion'

/** 数字上数：文案不变，进入视口时从 0 缓出到目标值 */
export function CountUp({
  value,
  prefix = '',
  suffix = '',
  duration = 1100,
  className,
  style,
}: {
  value: number
  prefix?: string
  suffix?: string
  duration?: number
  className?: string
  style?: CSSProperties
}) {
  const ref = useCountUp(value, prefix, suffix, duration)

  return (
    <span ref={ref} className={className} style={style}>
      {formatCount(value, prefix, suffix)}
    </span>
  )
}

/** 顶部阅读进度条 */
export function ScrollProgress() {
  const progress = useScrollProgress()

  return (
    <div className='motion-progress' aria-hidden='true'>
      <span style={{ transform: 'scaleX(' + progress + ')' }} />
    </div>
  )
}

/** 回到顶部：滚动超过可滚动高度的 40% 后出现 */
export function BackToTop() {
  const visible = useShowBackToTop()

  const toTop = () => {
    window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
  }

  return (
    <button
      type='button'
      className={'motion-to-top' + (visible ? ' is-visible' : '')}
      onClick={toTop}
      aria-label='回到顶部'
    >
      <IconArrowUp size={16} stroke={1.6} />
    </button>
  )
}

/** 进度条 + 回到顶部，挂在页面最外层 */
export function MotionChrome() {
  return (
    <>
      <ScrollProgress />
      <BackToTop />
    </>
  )
}

import { IconArrowUp } from '@tabler/icons-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import type { CSSProperties } from 'react'
import { EASE, formatCount, useCountUp, useScrollProgress, useShowBackToTop } from './motion'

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
      <motion.span style={{ scaleX: progress }} />
    </div>
  )
}

/** 回到顶部：滚动超过可滚动高度的 40% 后出现 */
export function BackToTop() {
  const visible = useShowBackToTop()
  const reduced = useReducedMotion()

  const toTop = () => {
    window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' })
  }

  return (
    <AnimatePresence>
      {visible && (
        <motion.button
          type='button'
          className='motion-to-top'
          onClick={toTop}
          aria-label='回到顶部'
          initial={{ opacity: 0, y: 10, scale: 0.92 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 10, scale: 0.92 }}
          transition={{ duration: 0.26, ease: EASE }}
        >
          <IconArrowUp size={16} stroke={1.6} />
        </motion.button>
      )}
    </AnimatePresence>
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

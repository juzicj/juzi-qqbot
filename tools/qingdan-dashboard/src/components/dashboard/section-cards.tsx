import { IconTrendingDown, IconTrendingUp } from "@tabler/icons-react"

import { Badge } from "@/components/ui/badge"
import {
  Card,
  CardAction,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { CountUp } from "@/motion-ui"
import { delay } from "@/motion"

export function SectionCards() {
  const cards = [
    {
      description: "本月已收款",
      value: 86400,
      prefix: "¥",
      suffix: "",
      badge: (
        <Badge variant="outline">
          <IconTrendingUp className="motion-icon" />
          +18.4%
        </Badge>
      ),
      line: (
        <div className="line-clamp-1 flex gap-2 font-medium">
          12 份报价单已结清
          <IconTrendingUp className="size-4 motion-icon" />
        </div>
      ),
      foot: "较上月同期",
    },
    {
      description: "待收款",
      value: 32100,
      prefix: "¥",
      suffix: "",
      badge: (
        <Badge variant="outline">
          <IconTrendingDown className="motion-icon" />
          -6.2%
        </Badge>
      ),
      line: (
        <div className="line-clamp-1 flex gap-2 font-medium">
          3 份在等客户付款
          <IconTrendingDown className="size-4 motion-icon" />
        </div>
      ),
      foot: "最久一份已等 11 天",
    },
    {
      description: "待确认报价单",
      value: 7,
      prefix: "",
      suffix: "",
      badge: (
        <Badge variant="outline">
          合计 <CountUp value={58400} prefix="¥" />
        </Badge>
      ),
      line: (
        <div className="line-clamp-1 flex gap-2 font-medium">
          最近一份 2 小时前发出
        </div>
      ),
      foot: "平均 4 份等你确认",
    },
    {
      description: "平均回款天数",
      value: 5,
      prefix: "",
      suffix: " 天",
      badge: (
        <Badge variant="outline">
          <IconTrendingUp className="motion-icon" />
          快 16 天
        </Badge>
      ),
      line: (
        <div className="line-clamp-1 flex gap-2 font-medium">
          从发出到收款
        </div>
      ),
      foot: "去年同期是 21 天",
    },
  ]

  return (
    <div className="grid grid-cols-1 gap-4 px-4 *:data-[slot=card]:bg-card lg:px-6 @xl/main:grid-cols-2 @5xl/main:grid-cols-4">
      {cards.map((card, index) => (
        <Card
          key={card.description}
          className="@container/card motion-lift"
          data-reveal
          style={delay(index * 90)}
        >
          <CardHeader>
            <CardDescription>{card.description}</CardDescription>
            <CardTitle className="num text-2xl font-semibold @[250px]/card:text-3xl">
              <CountUp
                value={card.value}
                prefix={card.prefix}
                suffix={card.suffix}
              />
            </CardTitle>
            <CardAction>{card.badge}</CardAction>
          </CardHeader>
          <CardFooter className="flex-col items-start gap-1.5 text-sm">
            {card.line}
            <div className="text-muted-foreground">{card.foot}</div>
          </CardFooter>
        </Card>
      ))}
    </div>
  )
}

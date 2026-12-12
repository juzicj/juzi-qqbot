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

export function SectionCards() {
  return (
    <div className="grid grid-cols-1 gap-4 px-4 *:data-[slot=card]:bg-card lg:px-6 @xl/main:grid-cols-2 @5xl/main:grid-cols-4">
      <Card className="@container/card">
        <CardHeader>
          <CardDescription>本月已收款</CardDescription>
          <CardTitle className="num text-2xl font-semibold @[250px]/card:text-3xl">
            ¥86,400
          </CardTitle>
          <CardAction>
            <Badge variant="outline">
              <IconTrendingUp />
              +18.4%
            </Badge>
          </CardAction>
        </CardHeader>
        <CardFooter className="flex-col items-start gap-1.5 text-sm">
          <div className="line-clamp-1 flex gap-2 font-medium">
            12 份报价单已结清
            <IconTrendingUp className="size-4" />
          </div>
          <div className="text-muted-foreground">较上月同期</div>
        </CardFooter>
      </Card>
      <Card className="@container/card">
        <CardHeader>
          <CardDescription>待收款</CardDescription>
          <CardTitle className="num text-2xl font-semibold @[250px]/card:text-3xl">
            ¥32,100
          </CardTitle>
          <CardAction>
            <Badge variant="outline">
              <IconTrendingDown />
              -6.2%
            </Badge>
          </CardAction>
        </CardHeader>
        <CardFooter className="flex-col items-start gap-1.5 text-sm">
          <div className="line-clamp-1 flex gap-2 font-medium">
            3 份在等客户付款
            <IconTrendingDown className="size-4" />
          </div>
          <div className="text-muted-foreground">最久一份已等 11 天</div>
        </CardFooter>
      </Card>
      <Card className="@container/card">
        <CardHeader>
          <CardDescription>待确认报价单</CardDescription>
          <CardTitle className="num text-2xl font-semibold @[250px]/card:text-3xl">
            7
          </CardTitle>
          <CardAction>
            <Badge variant="outline">合计 ¥58,400</Badge>
          </CardAction>
        </CardHeader>
        <CardFooter className="flex-col items-start gap-1.5 text-sm">
          <div className="line-clamp-1 flex gap-2 font-medium">
            最近一份 2 小时前发出
          </div>
          <div className="text-muted-foreground">平均 4 份等你确认</div>
        </CardFooter>
      </Card>
      <Card className="@container/card">
        <CardHeader>
          <CardDescription>平均回款天数</CardDescription>
          <CardTitle className="num text-2xl font-semibold @[250px]/card:text-3xl">
            5 天
          </CardTitle>
          <CardAction>
            <Badge variant="outline">
              <IconTrendingUp />
              快 16 天
            </Badge>
          </CardAction>
        </CardHeader>
        <CardFooter className="flex-col items-start gap-1.5 text-sm">
          <div className="line-clamp-1 flex gap-2 font-medium">
            从发出到收款
          </div>
          <div className="text-muted-foreground">去年同期是 21 天</div>
        </CardFooter>
      </Card>
    </div>
  )
}

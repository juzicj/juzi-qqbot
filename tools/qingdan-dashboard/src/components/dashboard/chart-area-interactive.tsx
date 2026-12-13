"use client"

import * as React from "react"
import { Area, AreaChart, CartesianGrid, XAxis } from "recharts"

import { useIsMobile } from "@/hooks/use-mobile"
import { cubicBezier } from "../../motion"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@/components/ui/toggle-group"

export const description = "An interactive area chart"

const chartData = [
  { date: "2026-09-14", desktop: 28, mobile: 17 },
  { date: "2026-09-18", desktop: 34, mobile: 22 },
  { date: "2026-09-22", desktop: 25, mobile: 19 },
  { date: "2026-09-26", desktop: 41, mobile: 27 },
  { date: "2026-09-30", desktop: 33, mobile: 24 },
  { date: "2026-10-04", desktop: 47, mobile: 31 },
  { date: "2026-10-08", desktop: 39, mobile: 26 },
  { date: "2026-10-12", desktop: 52, mobile: 38 },
  { date: "2026-10-16", desktop: 44, mobile: 33 },
  { date: "2026-10-20", desktop: 58, mobile: 41 },
  { date: "2026-10-24", desktop: 49, mobile: 36 },
  { date: "2026-10-28", desktop: 63, mobile: 47 },
  { date: "2026-11-01", desktop: 55, mobile: 42 },
  { date: "2026-11-05", desktop: 71, mobile: 55 },
  { date: "2026-11-09", desktop: 64, mobile: 49 },
  { date: "2026-11-13", desktop: 78, mobile: 61 },
  { date: "2026-11-17", desktop: 69, mobile: 54 },
  { date: "2026-11-21", desktop: 83, mobile: 66 },
  { date: "2026-11-25", desktop: 76, mobile: 58 },
  { date: "2026-11-29", desktop: 88, mobile: 71 },
  { date: "2026-12-03", desktop: 81, mobile: 64 },
  { date: "2026-12-07", desktop: 92, mobile: 76 },
  { date: "2026-12-11", desktop: 86, mobile: 69 },
]

const chartConfig = {
  visitors: {
    label: "本月发出与收款",
  },
  desktop: {
    label: "已发出报价单",
    color: "var(--border)",
  },
  mobile: {
    label: "已收款",
    color: "var(--primary)",
  },
} satisfies ChartConfig

export function ChartAreaInteractive() {
  const isMobile = useIsMobile()
  const [timeRange, setTimeRange] = React.useState("90d")

  React.useEffect(() => {
    if (isMobile) {
      setTimeRange("7d")
    }
  }, [isMobile])

  const filteredData = chartData.filter((item) => {
    const date = new Date(item.date)
    const referenceDate = new Date("2026-12-12")
    let daysToSubtract = 90
    if (timeRange === "30d") {
      daysToSubtract = 30
    } else if (timeRange === "7d") {
      daysToSubtract = 7
    }
    const startDate = new Date(referenceDate)
    startDate.setDate(startDate.getDate() - daysToSubtract)
    return date >= startDate
  })

  return (
    <Card className="@container/card motion-lift" data-reveal>
      <CardHeader>
        <CardTitle>本月发出与收款</CardTitle>
        <CardDescription>
          <span className="hidden @[540px]/card:block">
            近 3 个月合计
          </span>
          <span className="@[540px]/card:hidden">近 3 个月</span>
        </CardDescription>
        <CardAction>
          <ToggleGroup
            type="single"
            value={timeRange}
            onValueChange={setTimeRange}
            variant="outline"
            className="hidden *:data-[slot=toggle-group-item]:px-4! @[767px]/card:flex"
          >
            <ToggleGroupItem value="90d">近 3 个月</ToggleGroupItem>
            <ToggleGroupItem value="30d">近 30 天</ToggleGroupItem>
            <ToggleGroupItem value="7d">近 7 天</ToggleGroupItem>
          </ToggleGroup>
          <Select value={timeRange} onValueChange={setTimeRange}>
            <SelectTrigger
              className="flex w-40 **:data-[slot=select-value]:block **:data-[slot=select-value]:truncate @[767px]/card:hidden"
              size="sm"
              aria-label="Select a value"
            >
              <SelectValue placeholder="近 3 个月" />
            </SelectTrigger>
            <SelectContent className="rounded-xl">
              <SelectItem value="90d" className="rounded-lg">
                近 3 个月
              </SelectItem>
              <SelectItem value="30d" className="rounded-lg">
                近 30 天
              </SelectItem>
              <SelectItem value="7d" className="rounded-lg">
                近 7 天
              </SelectItem>
            </SelectContent>
          </Select>
        </CardAction>
      </CardHeader>
      <CardContent className="px-2 pt-4 sm:px-6 sm:pt-6">
        <ChartContainer
          config={chartConfig}
          className="aspect-auto h-[250px] w-full"
        >
          <AreaChart data={filteredData}>
            <defs>
              <linearGradient id="fillDesktop" x1="0" y1="0" x2="0" y2="1">
                <stop
                  offset="5%"
                  stopColor="var(--color-desktop)"
                  stopOpacity={1.0}
                />
                <stop
                  offset="95%"
                  stopColor="var(--color-desktop)"
                  stopOpacity={0.1}
                />
              </linearGradient>
              <linearGradient id="fillMobile" x1="0" y1="0" x2="0" y2="1">
                <stop
                  offset="5%"
                  stopColor="var(--color-mobile)"
                  stopOpacity={0.8}
                />
                <stop
                  offset="95%"
                  stopColor="var(--color-mobile)"
                  stopOpacity={0.1}
                />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="date"
              tickLine={false}
              axisLine={false}
              tickMargin={8}
              minTickGap={32}
              tickFormatter={(value) => {
                const date = new Date(value)
                return date.toLocaleDateString("zh-CN", {
                  month: "short",
                  day: "numeric",
                })
              }}
            />
            <ChartTooltip
              cursor={false}
              content={
                <ChartTooltipContent
                  labelFormatter={(value) => {
                    return new Date(value).toLocaleDateString("zh-CN", {
                      month: "numeric",
                      day: "numeric",
                    })
                  }}
                  indicator="dot"
                />
              }
            />
            <Area
              dataKey="mobile"
              type="natural"
              fill="url(#fillMobile)"
              stroke="var(--color-mobile)"
              stackId="a"
              animationDuration={900}
              animationEasing={cubicBezier(0.22, 1, 0.36, 1)}
            />
            <Area
              dataKey="desktop"
              type="natural"
              fill="url(#fillDesktop)"
              stroke="var(--color-desktop)"
              stackId="a"
              animationDuration={900}
              animationEasing={cubicBezier(0.22, 1, 0.36, 1)}
            />
          </AreaChart>
        </ChartContainer>
      </CardContent>
    </Card>
  )
}

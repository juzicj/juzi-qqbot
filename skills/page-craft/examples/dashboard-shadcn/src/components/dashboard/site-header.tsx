import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { SidebarTrigger } from "@/components/ui/sidebar"
import { CountUp } from "@/motion-ui"
import { useScrolledPast } from "@/motion"

export function SiteHeader() {
  const scrolled = useScrolledPast(80)

  return (
    <header
      className={
        "motion-header sticky top-0 z-30 flex h-(--header-height) shrink-0 items-center gap-2 border-b transition-[width,height] ease-linear group-has-data-[collapsible=icon]/sidebar-wrapper:h-(--header-height)" +
        (scrolled ? " is-scrolled" : "")
      }
    >
      <div className="flex w-full items-center gap-1 px-4 lg:gap-2 lg:px-6">
        <SidebarTrigger className="-ml-1" />
        <Separator
          orientation="vertical"
          className="mx-2 data-[orientation=vertical]:h-4"
        />
        <h1 className="text-base font-medium">概览</h1>
        <div className="ml-auto flex items-center gap-2">
          <span className="hidden text-sm text-muted-foreground sm:inline num">
            本月已收款 <CountUp value={86400} prefix="¥" />
          </span>
          <Button variant="ghost" asChild size="sm">
            <a href="#">查看对账单</a>
          </Button>
        </div>
      </div>
    </header>
  )
}

import { Switch, Route, Router } from "wouter";
import { useHashLocation } from "wouter/use-hash-location";

// wouter's route patterns require an exact (or loose-prefix) match against
// the WHOLE location string, query included — "/?space=lincoln-apartment"
// does not match path="/" at all, so a deep link like
// "/#/?space=lincoln-apartment&mode=stay" fell through to the NotFound
// route instead of ever rendering BookPage. Strip the query for ROUTE
// MATCHING only; the real browser hash (query included) is untouched, and
// book.tsx's deep-link effect reads window.location.hash directly, not this
// hook, so it still sees the full query string.
function useHashLocationForRouting(): ReturnType<typeof useHashLocation> {
  const [location, navigate] = useHashLocation();
  return [location.split("?")[0] || "/", navigate];
}
(useHashLocationForRouting as any).hrefs = (useHashLocation as any).hrefs;
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/not-found";
import BookPage from "@/pages/book";
import AdminPage from "@/pages/admin";
import { Shell } from "@/components/shell";
import { AdminProvider, BookingProvider } from "@/lib/booking-store";
import { useEmbedHeightReporter } from "@/hooks/use-embed-height";

function AppRouter() {
  return (
    <Shell>
      <Switch>
        <Route path="/" component={BookPage} />
        <Route path="/admin" component={AdminPage} />
        <Route component={NotFound} />
      </Switch>
    </Shell>
  );
}

function App() {
  // Keeps the Squarespace iframe sized to our content. No-op when not embedded.
  useEmbedHeightReporter();

  return (
    <QueryClientProvider client={queryClient}>
      <AdminProvider>
        <BookingProvider>
          <TooltipProvider>
            <Toaster />
            <Router hook={useHashLocationForRouting}>
              <AppRouter />
            </Router>
          </TooltipProvider>
        </BookingProvider>
      </AdminProvider>
    </QueryClientProvider>
  );
}

export default App;

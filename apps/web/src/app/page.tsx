import ChatApp from "@/components/ChatApp";
import { getServerApiUrl } from "@/lib/server-api-url";

export default function Home() {
  return <ChatApp apiUrl={getServerApiUrl()} />;
}

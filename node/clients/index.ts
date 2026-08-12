import { IOClients } from '@vtex/api'

import CatalogProxyClient from './catalogProxy'
import KeywordFetcher from './keywordFetcher'
import MessagesProxyClient from './messagesProxy'
import TelemetryIngressClient from './telemetryIngress'
import XmlFetcher from './xmlFetcher'
import SitemapFetcher from './sitemapFetcher'

export class Clients extends IOClients {
  public get keywordFetcher() {
    return this.getOrSet('KeywordFetcher', KeywordFetcher)
  }

  public get xmlFetcher() {
    return this.getOrSet('XmlFetcher', XmlFetcher)
  }

  public get sitemapFetcher() {
    return this.getOrSet('SitemapFetcher', SitemapFetcher)
  }

  public get catalogProxy() {
    return this.getOrSet('CatalogProxy', CatalogProxyClient)
  }

  public get messagesProxy() {
    return this.getOrSet('MessagesProxy', MessagesProxyClient)
  }

  public get telemetryIngress() {
    return this.getOrSet('TelemetryIngress', TelemetryIngressClient)
  }
}

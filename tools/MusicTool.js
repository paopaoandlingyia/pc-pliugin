import fetch from 'node-fetch'
// 确保 segment 可用，根据你的环境调整
// import { segment } from 'icqq'
import { AbstractTool } from './AbstractTool.js'

export class MusicTool extends AbstractTool {
  name = 'music'

  parameters = {
    type: 'object',
    properties: {
      keyword: {
        type: 'string',
        description: '音乐的标题或关键词, 可以是歌曲名或歌曲名+歌手名的组合'
      },
      source: {
        type: 'string',
        description: '音乐源(可选): netease, tencent, migu, kugou, kuwo等'
      }
    },
    required: ['keyword']
  }

  async searchAndSend(keyword, source = 'netease', quality = '999', e) {
    const sourceTypeMap = {
      'netease': '163', 'tencent': 'qq', 'migu': 'migu',
      'kugou': 'kugou', 'kuwo': 'kuwo', /* ... 其他 ... */
    }

    try {
      const searchUrl = `https://music-api.gdstudio.xyz/api.php?types=search&source=${encodeURIComponent(source)}&name=${encodeURIComponent(keyword)}&count=1&pages=1`
      logger.debug(`[MusicTool] Searching: ${searchUrl}`)
      let response = await fetch(searchUrl)

      if (!response.ok) return `搜索音乐失败: ${response.status} ${response.statusText}`

      let json = await response.json()
      if (!json || json.length === 0 || !Array.isArray(json)) {
        logger.warn(`[MusicTool] No results found for: ${keyword} (source: ${source})`)
        return '没有找到相关音乐'
      }

      const song = json[0]
      const songInfo = `找到音乐：${song.name} - ${song.artist.join('&')}`
      logger.info(`[MusicTool] Found: ${songInfo}`)

      const urlApi = `https://music-api.gdstudio.xyz/api.php?types=url&source=${encodeURIComponent(source)}&id=${encodeURIComponent(song.id)}&br=${encodeURIComponent(quality)}`
      logger.debug(`[MusicTool] Getting URL: ${urlApi}`)
      let urlResponse = await fetch(urlApi)

      if (!urlResponse.ok) {
         logger.warn(`[MusicTool] Failed to get URL: ${urlResponse.status}`)
         return `${songInfo}\n但获取音乐链接失败: ${urlResponse.status}`
      }

      let urlJson = await urlResponse.json()
      if (!urlJson || !urlJson.url) {
        logger.warn(`[MusicTool] Failed to get URL: Empty response or no URL field.`)
        return `${songInfo}\n但获取音乐链接失败`
      }

      try {
        const audioUrl = urlJson.url.replace(/\\/g, '')
        const musicType = sourceTypeMap[source] || 'custom'

        const musicShare = {
          type: 'music',
          data: {
            type: musicType,
            url: `https://ys.mihoyo.com`,
            audio: audioUrl,
            title: song.name,
            image: 'https://a1.qpic.cn/psc?/V50fMNds2W1QwY0VwWFs14Ybl32EkT6C/bqQfVz5yrrGYSXMvKr.cqe*GR1SLmDZsTtxamgr05yicydVKDzrkDmhY*WeYznEJYDlJ9psyRgLObB1ak783*Wj4seBHkK*k.ALPcSrs760!/b&ek=1&kp=1&pt=0&bo=OAQ4BDgEOAQWADA!&tl=3&vuin=1986222516&tm=1742785200&dis_t=1742787735&dis_k=772774975fb845aa1c25f353736ac8b2&sce=60-2-2&rf=viewer_311',
            singer: song.artist.join('&')
          }
        }

        const nextSongButton = segment.button({
            text: '再来一首',
            input: '再来一首'
        });

        // 发送音乐卡片和按钮
        await e.reply(musicShare);
        const delayMilliseconds = 1000;
            await new Promise(resolve => setTimeout(resolve, delayMilliseconds));
            await e.reply(nextSongButton);
        return true;

      } catch (err) {
        return `${songInfo}\n发送失败：${err.message || err}`
      }
    } catch (err) {
      return `搜索音乐失败：${err.message || err}`
    }
  }

  func = async function (opts, e) {
    let { keyword, source = 'netease', quality = '999' } = opts
    const result = await this.searchAndSend(keyword, source, quality, e);
    if (typeof result === 'string') {
      return result;
    }
    return '音乐已发送';
  }

  description = 'Useful when you want to search and share music. You can specify music source.'
}

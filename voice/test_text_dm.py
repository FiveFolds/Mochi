import asyncio
import time
import unittest
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock
from text_dm import TextDM

class Group:
    # Like discord.py-self's GroupChannel: no get_partial_message, only fetch_message.
    def __init__(self, cid=777777777777777777):
        self.id=cid
        self.send=AsyncMock()
        self.partial=SimpleNamespace(add_reaction=AsyncMock())
        self.fetch_message=AsyncMock(return_value=self.partial)

class DM:
    def __init__(self, account=11, cid=44):
        self.recipient=SimpleNamespace(id=account)
        self.id=cid
        self.send=AsyncMock()
        self.partial=SimpleNamespace(add_reaction=AsyncMock())
    def get_partial_message(self, mid):
        return self.partial

class TextTests(unittest.IsolatedAsyncioTestCase):
    def make(self):
        class Allowed:
            def __init__(self, **kw): self.kw = kw
            @staticmethod
            def none(): return 'none'
        d=SimpleNamespace(DMChannel=DM,GroupChannel=Group,AllowedMentions=Allowed,MessageReference=lambda **kw:('ref',kw['message_id'],kw['channel_id'],kw['fail_if_not_exists']))
        adapter=TextDM(SimpleNamespace(user=SimpleNamespace(id=33)),d,{'11':'91','22':'92'},'33')
        adapter.enabled=True;adapter.writer=object();adapter.write=AsyncMock()
        return adapter
    def msg(self, channel=None, **kw):
        m=SimpleNamespace(author=SimpleNamespace(id=11,bot=False),channel=channel or DM(),id=55,guild=None,webhook_id=None,content='hello',created_at=datetime.now(timezone.utc),attachments=[],reference=None,embeds=[],is_system=lambda:False)
        for k,v in kw.items():setattr(m,k,v)
        return m
    async def test_filter_echo_foreign_group_bot_system(self):
        a=self.make()
        for m in [self.msg(author=SimpleNamespace(id=33,bot=False)),self.msg(channel=DM(99)),self.msg(channel=object()),self.msg(guild=object()),self.msg(author=SimpleNamespace(id=11,bot=True)),self.msg(webhook_id=1),self.msg(is_system=lambda:True)]:
            await a.message(m)
        self.assertEqual(a.write.await_count,0)
    async def test_inbound_duplicate_and_real_metadata(self):
        a=self.make();m=self.msg(attachments=[SimpleNamespace(url='https://cdn.discordapp.com/attachments/1/2/3.mp4',content_type='video/mp4',size=50)])
        await a.message(m);await a.message(m)
        self.assertEqual(a.write.await_count,1)
        row=a.write.call_args.args[0]
        self.assertEqual(row['owner'],'91');self.assertEqual(row['account'],'11');self.assertEqual(row['attachments'][0]['mime'],'video/mp4');self.assertEqual(row['attachments'][0]['filename'],'attachment')
    async def test_send_ack_only_after_sdk_success_reply_and_no_mentions(self):
        a=self.make();channel=DM();await a.message(self.msg(channel))
        m={'request':'a'*32,'type':'send','account':'11','owner':'91','channel':'44','self':'33','text':'result','replyTo':'55'}
        await a.command(m)
        channel.send.assert_awaited_once()
        self.assertEqual(channel.send.call_args.kwargs['allowed_mentions'],'none')
        self.assertFalse(channel.send.call_args.kwargs['mention_author'])
        with self.assertRaises(ValueError):await a.command(m)
        bad={**m,'request':'b'*32,'account':'22','owner':'92'}
        with self.assertRaises(ValueError):await a.command(bad)
        channel.send.side_effect=RuntimeError('private HTTP error')
        with self.assertRaises(RuntimeError):await a.command({**m,'request':'c'*32})
    async def test_reaction_requires_accepted_target(self):
        a=self.make();channel=DM();await a.message(self.msg(channel))
        m={'request':'d'*32,'type':'react','account':'11','owner':'91','channel':'44','self':'33','id':'55','emoji':'⭐'}
        await a.command(m);channel.partial.add_reaction.assert_awaited_once_with('⭐')
        with self.assertRaises(ValueError):await a.command({**m,'request':'e'*32,'id':'66'})
    async def test_send_returns_id_and_her_own_message_can_be_reacted_to(self):
        a=self.make();channel=DM();await a.message(self.msg(channel))
        channel.send.return_value=SimpleNamespace(id=123456789012345678)
        m={'request':'aa'*16,'type':'send','account':'11','owner':'91','channel':'44','self':'33','text':'approval?'}
        await a.command(m)
        self.assertEqual(m['_sent_id'],'123456789012345678')
        self.assertIn(('44','123456789012345678'),a.own_sent)
        # The approval message she just sent is a valid reaction target, unlike before.
        await a.command({'request':'bb'*16,'type':'react','account':'11','owner':'91','channel':'44','self':'33','id':'123456789012345678','emoji':'👍'})
        channel.partial.add_reaction.assert_awaited_once_with('👍')
    async def test_forwards_owner_reactions_only_for_tracked_messages(self):
        a=self.make();await a.message(self.msg(DM()));a.write.reset_mock()
        a.own_sent[('44','7')]=time.monotonic()+60
        await a.reaction(SimpleNamespace(user_id=11,message_id=7,channel_id=44,emoji=SimpleNamespace(name='👍')))
        self.assertEqual(a.write.await_count,1)
        row=a.write.call_args.args[0]
        self.assertEqual((row['type'],row['message_id'],row['emoji']),( 'reaction','7','👍'))
        a.write.reset_mock()
        for payload in [SimpleNamespace(user_id=11,message_id=999,channel_id=44,emoji=SimpleNamespace(name='👍')),
                        SimpleNamespace(user_id=22,message_id=7,channel_id=44,emoji=SimpleNamespace(name='👍')),
                        SimpleNamespace(user_id=33,message_id=7,channel_id=44,emoji=SimpleNamespace(name='👍')),
                        SimpleNamespace(user_id=11,message_id=7,channel_id=99,emoji=SimpleNamespace(name='👍'))]:
            await a.reaction(payload)
        self.assertEqual(a.write.await_count,0,'untracked, foreign, self and other-channel reactions stay quiet')
    async def test_restart_restores_only_owner_dm_destinations_for_unprompted_sends(self):
        a=self.make();owner=DM(11,44)
        a.client.private_channels=[owner,DM(99,77),object(),SimpleNamespace(recipient=None,id=5)]
        await a.restore_destinations()
        self.assertEqual(a.write.await_count,1)
        self.assertEqual(a.write.call_args.args[0],{'type':'destination','self':'33','account':'11','owner':'91','channel':'44'})
        await a.command({'request':'f'*32,'type':'send','account':'11','owner':'91','channel':'44','self':'33','text':'reminder'})
        owner.send.assert_awaited_once()
        with self.assertRaises(ValueError):await a.command({'request':'g'*32,'type':'send','account':'99','owner':'91','channel':'77','self':'33','text':'x'})
    async def test_restore_never_replaces_a_channel_learned_from_a_message(self):
        a=self.make();await a.message(self.msg(DM(11,44)));a.write.reset_mock()
        a.client.private_channels=[DM(11,45)]
        await a.restore_destinations()
        self.assertEqual(a.write.await_count,0);self.assertEqual(str(a.channels['11'].id),'44')
    async def test_disabled_no_reader_or_messages(self):
        a=self.make();a.enabled=False;await a.ready();await a.message(self.msg());self.assertEqual(a.write.await_count,0)

    async def test_expired_requests_are_pruned_so_commands_never_permanently_lock_out(self):
        a = self.make(); channel = DM(); await a.message(self.msg(channel))
        # 4,096 long-finished requests must be pruned, never counted against the budget (they used to lock out sends).
        a.requests = {format(i, '032x'): time.monotonic() - 1 for i in range(4096)}
        m = {'request': 'e' * 32, 'type': 'send', 'account': '11', 'owner': '91', 'channel': '44', 'self': '33', 'text': 'still works'}
        await a.command(m)
        channel.send.assert_awaited_once()
        # A still-live claim is retained and rejects a replay.
        self.assertIn('e' * 32, a.requests)
        with self.assertRaises(ValueError): await a.command(m)

    async def test_chunked_upload_exact_owner_ack_and_no_retry(self):
        import base64
        a=self.make();channel=DM();await a.message(self.msg(channel))
        class File:
            def __init__(self, fp, filename):
                self.fp,self.filename=fp,filename
            def close(self):self.fp.close()
        a.discord.File=File
        channel.send.return_value=SimpleNamespace(id=99,channel=channel,attachments=[object()])
        counter=0
        def command(kind, **kw):
            nonlocal counter
            counter+=1
            return dict(request=format(counter,'032x'),type=kind,account='11',owner='91',channel='44',self='33',upload='f'*32,**kw)
        await a.command(command('file_begin',size=3,filename='safe.txt'))
        with self.assertRaises(ValueError):
            await a.command({**command('file_chunk',offset=0,data=base64.b64encode(b'abc').decode()),'owner':'92'})
        self.assertEqual(channel.send.await_count,0)
        await a.command(command('file_chunk',offset=0,data=base64.b64encode(b'abc').decode()))
        await a.command(command('file_finish'))
        self.assertEqual(channel.send.await_count,1)
        self.assertEqual(channel.send.call_args.kwargs['allowed_mentions'],'none')
        with self.assertRaises(ValueError):await a.command(command('file_finish'))
        self.assertEqual(channel.send.await_count,1)
    async def test_upload_caps_incomplete_and_sdk_failure(self):
        import base64
        a=self.make();channel=DM();await a.message(self.msg(channel))
        class File:
            def __init__(self, fp, filename):self.fp=fp
            def close(self):self.fp.close()
        a.discord.File=File
        counter=0
        def command(kind, **kw):
            nonlocal counter
            counter+=1
            return dict(request=format(counter,'032x'),type=kind,account='11',owner='91',channel='44',self='33',upload='a'*32,**kw)
        for size,filename in [(8388609,'a.txt'),(3,'../outside'),(0,'a.txt')]:
            with self.assertRaises(ValueError):await a.command(command('file_begin',size=size,filename=filename))
        await a.command(command('file_begin',size=3,filename='a.txt'))
        with self.assertRaises(ValueError):await a.command(command('file_finish'))
        self.assertEqual(channel.send.await_count,0)
        await a.command(command('file_begin',size=3,filename='a.txt'))
        with self.assertRaises(ValueError):await a.command(command('file_chunk',offset=1,data='YWJj'))
        await a.command(command('file_chunk',offset=0,data='YWJj'))
        channel.send.side_effect=RuntimeError('sdk error')
        with self.assertRaises(RuntimeError):await a.command(command('file_finish'))
        with self.assertRaises(ValueError):await a.command(command('file_finish'))
        self.assertEqual(channel.send.await_count,1)

if __name__=='__main__':unittest.main()

class GroupTests(unittest.IsolatedAsyncioTestCase):
    make, msg = TextTests.make, TextTests.msg
    def gmsg(self, author=11, content='kamakura hi', channel=None, **kw):
        m=self.msg(channel or Group(),author=SimpleNamespace(id=author,bot=False,display_name='Ann'),content=content,mentions=[])
        if kw.pop('bot_author',False):m.author.bot=True
        for k,v in kw.items():setattr(m,k,v)
        return m
    async def test_only_joined_groups_and_an_owner_join_are_forwarded(self):
        a=self.make()
        await a.message(self.gmsg(22,'hello'))
        await a.message(self.gmsg(99,'/join'))
        self.assertEqual(a.write.await_count,0,'not joined: a guest message and a guest /join are dropped')
        await a.message(self.gmsg(11,'/join',id=56))
        self.assertEqual(a.write.call_args.args[0]['type'],'group_message');self.assertEqual(a.write.call_args.args[0]['owner'],'91')
        a.groups={'777777777777777777'}
        await a.message(self.gmsg(99,'kamakura hi',id=57))
        row=a.write.call_args.args[0]
        self.assertEqual((row['author'],row['owner'],row['name'],row['attachments']),('99',None,'Ann',[]))
        friend=SimpleNamespace(id=22,display_name='Bob')
        await a.message(self.gmsg(99,'yeah',id=62,reference=SimpleNamespace(message_id=5,resolved=SimpleNamespace(author=friend,content='anyone up?')),mentions=[SimpleNamespace(id=22)]))
        row=a.write.call_args.args[0]
        self.assertEqual((row['repliedToId'],row['repliedToName'],row['repliedToSelf'],row['mentioned'],row['mentionsOthers']),('22','Bob',False,False,True))
        for m in [self.gmsg(99,id=58,bot_author=True),self.gmsg(99,id=59,webhook_id=1),self.gmsg(99,id=60,is_system=lambda:True),self.gmsg(33,id=61)]:
            await a.message(m)
        self.assertEqual(a.write.await_count,3,'bots, webhooks, system messages and her own echo are dropped')
    async def test_sends_only_to_joined_group_channels_without_pings(self):
        a=self.make();g=Group();a.groups={'777777777777777777'}
        await a.message(self.gmsg(99,'kamakura',g))
        m={'request':'f'*32,'type':'send','group':True,'channel':'777777777777777777','self':'33','text':'hey','replyTo':'55'}
        await a.command(m)
        g.send.assert_awaited_once();self.assertEqual(g.send.call_args.kwargs['allowed_mentions'],'none')
        self.assertEqual(g.send.call_args.kwargs['reference'],('ref',55,777777777777777777,False),'a reply in a group DM is a MessageReference')
        await a.command({'request':'e'*32,'type':'react','group':True,'channel':'777777777777777777','self':'33','id':'55','emoji':'😭'})
        g.fetch_message.assert_awaited_once_with(55);g.partial.add_reaction.assert_awaited_once_with('😭')
        a.groups=set()
        with self.assertRaises(ValueError):await a.command({**m,'request':'1'*32})
        with self.assertRaises(ValueError):await a.command({**m,'request':'2'*32,'group':False})

    async def test_group_pings_only_explicit_members_never_everyone_or_roles(self):
        a=self.make();g=Group();g.recipients=[SimpleNamespace(id=111111111111111111),SimpleNamespace(id=222222222222222222)]
        a.groups={'777777777777777777'}
        await a.message(self.gmsg(111111111111111111,'kamakura',g))
        m={'request':'a'*32,'type':'send','group':True,'channel':'777777777777777777','self':'33','text':'hey <@222222222222222222> and <@999999999999999999>','replyTo':'55'}
        await a.command(m)
        mentions=g.send.call_args.kwargs['allowed_mentions']
        self.assertEqual(mentions.kw, {'everyone': False, 'roles': False, 'users': [SimpleNamespace(id=222222222222222222)], 'replied_user': False})
        await a.command({'request':'b'*32,'type':'send','group':True,'channel':'777777777777777777','self':'33','text':'no ping here'})
        self.assertEqual(g.send.call_args.kwargs['allowed_mentions'],'none')
        dm=DM();await a.message(self.msg(dm))
        await a.command({'request':'c'*32,'type':'send','account':'11','owner':'91','channel':'44','self':'33','text':'hey <@222222222222222222>'})
        self.assertEqual(dm.send.call_args.kwargs['allowed_mentions'],'none','DMs still never ping')

    async def test_unsend_deletes_only_her_own_newest_messages(self):
        a=self.make();g=Group();a.groups={'777777777777777777'}
        await a.message(self.gmsg(99,'kamakura',g))
        def row(author,content):return SimpleNamespace(author=SimpleNamespace(id=author),content=content,delete=AsyncMock())
        rows=[row(33,'third'),row(99,'a guest line'),row(33,'second thing'),row(33,'first thing'),row(11,'the owner')]
        async def history(limit=60):
            for r in rows:yield r
        g.history=history
        m={'request':'a'*32,'type':'unsend','group':True,'channel':'777777777777777777','self':'33','count':2}
        await a.command(m)
        self.assertEqual([r.delete.await_count for r in rows],[1,0,1,0,0])
        await a.command({**m,'request':'b'*32,'count':5,'contains':'FIRST'})
        self.assertEqual([r.delete.await_count for r in rows],[1,0,1,1,0])
        with self.assertRaises(ValueError):await a.command({**m,'request':'c'*32,'count':1,'contains':'nothing like this'})
        with self.assertRaises(ValueError):await a.command({**m,'request':'d'*32,'count':50})

    def test_group_members_roster_excludes_self_and_invalid_ids(self):
        a=self.make();g=Group()
        g.recipients=[SimpleNamespace(id=33,display_name='self'),SimpleNamespace(id=111111111111111111,display_name='Ann'),SimpleNamespace(id=222222222222222222,name='bob'),SimpleNamespace(id='bad',display_name='x')]
        self.assertEqual(a.group_members(g),[{'id':'111111111111111111','name':'Ann'},{'id':'222222222222222222','name':'bob'}])

    async def test_unnamed_group_dm_titles_fall_back_to_recipient_names(self):
        a=self.make();g=Group();g.name=None
        g.recipients=[SimpleNamespace(id=33,name='self',display_name='self'),SimpleNamespace(id=11,display_name='Ann'),SimpleNamespace(id=22,name='bob')]
        a.groups={str(g.id)}
        await a.message(self.gmsg(99,'kamakura',g))
        self.assertEqual(a.write.call_args.args[0]['title'],'Ann, bob')
        self.assertNotIn('self',a.write.call_args.args[0]['title'])

    async def test_results_say_when_nothing_was_sent(self):
        a=self.make();g=Group();a.groups={'777777777777777777'}
        await a.message(self.gmsg(99,'kamakura',g))
        lines=[{'request':'1'*32,'type':'send','group':True,'channel':'777777777777777777','self':'33','text':'hi','replyTo':'404'},
               {'request':'2'*32,'type':'send','group':True,'channel':'777777777777777777','self':'33','text':'hi'}]
        g.send=AsyncMock(side_effect=[asyncio.TimeoutError()])
        reader=asyncio.StreamReader();[reader.feed_data((__import__('json').dumps(l)+'\n').encode()) for l in lines];reader.feed_eof()
        a.reader=reader;a.writer=SimpleNamespace(close=lambda:None)
        await a.commands()
        results=[c.args[0] for c in a.write.call_args_list if c.args[0].get('type')=='result']
        self.assertEqual([(r['ok'],r.get('refused',False)) for r in results],[(False,True),(False,False)],'an unknown reply target is refused before sending; a timeout after sending started is unconfirmed')

    async def test_a_clock_running_behind_does_not_drop_live_messages(self):
        from datetime import timedelta
        a=self.make();a.groups={'777777777777777777'}
        await a.message(self.gmsg(99,'kamakura',Group(),created_at=datetime.now(timezone.utc)+timedelta(minutes=16),id=901))
        self.assertEqual(a.write.await_count,1,'16 minutes "in the future" is this clock being behind, not a replay')
        await a.message(self.gmsg(99,'kamakura',Group(),created_at=datetime.now(timezone.utc)-timedelta(minutes=5),id=902))
        self.assertEqual(a.write.await_count,1,'an old message is still a replay')

class EmbedTests(unittest.TestCase):
    def test_gif_picker_embeds_become_preview_images_from_the_discord_proxy_only(self):
        gif=SimpleNamespace(type='gifv',thumbnail=SimpleNamespace(proxy_url='https://media.discordapp.net/external/a/https/media.tenor.com/x.png'),image=None)
        link=SimpleNamespace(type='rich',thumbnail=SimpleNamespace(proxy_url='https://media.discordapp.net/external/b/x.png'),image=None)
        foreign=SimpleNamespace(type='image',thumbnail=SimpleNamespace(proxy_url='https://evil.example/x.png'),image=None)
        out=TextDM.embed_media(SimpleNamespace(embeds=[gif,link],attachments=[]))
        self.assertEqual([a['url'] for a in out],['https://media.discordapp.net/external/a/https/media.tenor.com/x.png'])
        self.assertEqual(TextDM.embed_media(SimpleNamespace(embeds=[foreign],attachments=[])),[])
        self.assertEqual(TextDM.embed_media(SimpleNamespace(embeds=[gif],attachments=[1,2,3,4])),[],'four attachments already')

class ReconnectTests(unittest.IsolatedAsyncioTestCase):
    """Nov 24: core restarted, the old text socket died, TextDM.ready() saw a non-None writer and never
    reconnected, so every inbound DM was dropped for two hours while the container looked healthy."""

    def make(self, writer):
        adapter = TextDM(SimpleNamespace(user=SimpleNamespace(id=33)), SimpleNamespace(), {'11': '91'}, '33')
        adapter.enabled = True
        adapter.writer = writer
        adapter.write = AsyncMock()
        return adapter

    async def test_ready_reconnects_when_the_previous_connection_is_marked_dead(self):
        class Dead:
            def is_closing(self): return False
            def close(self): pass
            _kamakura_dead = True
        adapter = self.make(Dead())
        # The socket path is not configured here, so a reconnect attempt must be made rather than skipped.
        with self.assertRaises(Exception):
            await adapter.ready()
        self.assertIsNone(adapter.writer, 'the dead writer is dropped before reconnecting')

    async def test_ready_sends_ready_on_an_open_connection_without_reconnecting(self):
        class Live:
            def is_closing(self): return False
            def close(self): pass
        live = Live()
        adapter = self.make(live)
        adapter.restore_destinations = AsyncMock()
        await adapter.ready()
        self.assertIs(adapter.writer, live, 'an open connection is reused')
        adapter.write.assert_awaited_with({'type': 'ready', 'self': '33'})

    async def test_a_reader_loop_closes_only_the_connection_it_started_on(self):
        """ready() replaces self.writer on reconnect; the old loop must not close the new one."""
        class W:
            def __init__(self): self.closed = False
            def is_closing(self): return self.closed
            def close(self): self.closed = True
        class R:
            def __init__(self): self.q = asyncio.Queue()
            async def readline(self): return await self.q.get()
        old, new, r = W(), W(), R()
        adapter = self.make(old)
        adapter.reader = r
        task = asyncio.create_task(adapter.commands())
        await asyncio.sleep(0)
        adapter.writer = new      # a reconnect happened while the old loop was still reading
        r.q.put_nowait(b'')       # the old connection reaches EOF
        await task
        self.assertTrue(old.closed, 'the old connection is closed')
        self.assertFalse(new.closed, 'the live connection is left alone')

    async def test_a_successful_command_keeps_the_reader_loop_alive(self):
        """reason was only assigned on the failure path, so every success raised UnboundLocalError and the
        reader loop died, closing the authenticated socket and timing out replies (Nov 24)."""
        class W:
            def is_closing(self): return False
            def close(self): pass
        class R:
            def __init__(self): self.lines = [b'{"type":"send"}\n']
            async def readline(self): return self.lines.pop(0) if self.lines else b''
        adapter = self.make(W())
        adapter.reader = R()
        adapter.write = AsyncMock()
        adapter.command = AsyncMock(return_value=None)
        await adapter.commands()
        adapter.write.assert_awaited()
        payload = adapter.write.call_args.args[0]
        self.assertTrue(payload['ok'], 'the command is reported as succeeded')
        self.assertNotIn('reason', payload, 'no reason on a success')
